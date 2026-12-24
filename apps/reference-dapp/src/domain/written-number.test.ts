// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { amountReadings, figureOfAnother, pairedOtherwise, spokenNumbers, writtenPairs, type WrittenPart } from './written-number';

const values = (text: string) => spokenNumbers(text).map(({ value }) => value), percents = (text: string) => spokenNumbers(text).filter(({ percent }) => percent).map(({ value }) => value);
describe('a number said in words', () => {
  it.each<[string, string]>([
    ['duas horas', '2'], ['two hours', '2'], ['dos horas', '2'], ['cinquenta USDC', '50'], ['fifty bucks', '50'], ['cincuenta USDC', '50'], ['cinquentinha', '50'], ['vinte e cinco', '25'], ['twenty-five', '25'], ['veinticinco', '25'], ['treinta y cinco', '35'],
    ['cento e vinte', '120'], ['three hundred', '300'], ['three thousand', '3000'], ['três mil', '3000'], ['3 mil', '3000'], ['90k', '90000'], ['mil e quinhentos', '1500'], ['two thousand five hundred', '2500'], ['um milhão', '1000000'], ['1,5 mil', '1500'], ['an hour and a half', '1.5'], ['uma hora e meia', '0.5'],
  ])('%s is %s', (text, value) => { expect(values(text)).toContain(value); });
  it.each<[string, string, string]>([
    ['um milhão e meio', '1500000', '1000000.5'], ['dois milhões e meio de USDC', '2500000', '2000000.5'], ['a million and a half', '1500000', '1.5'], ['two and a half million', '2500000', '2.5'], ['dois e meio milhões', '2500000', '2.5'],
    ['meio milhão', '500000', '0.5'], ['half a million', '500000', '0.5'], ['medio millón', '500000', '0.5'], ['un millón y medio', '1500000', '1000000.5'], ['1 million and a half', '1500000', '1000000.5'],
  ])('a half beside a scale is half of it: %s is %s and not %s', (text, value, not) => { expect(values(text)).toContain(value); expect(values(text)).not.toContain(not); });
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
  it('a figure beside somebody is theirs, whatever else is written, and another\'s amount is told from one that is nobody\'s', () => {
    const paid = (parts: readonly (string | number)[], typed: Readonly<Record<string, string>>) => figureOfAnother(parts.map((part): WrittenPart => typeof part === 'string' ? { of: part } : { readings: [String(Math.abs(part))], word: part < 0 ? 'USDC' : '' }), Object.entries(typed).map(([of, value]) => ({ of, value, word: 'USDC' })));
    for (const parts of [[30, 'ana', 20, 'bia'], [50, 30, 'ana', 20, 'bia'], [30, 'ana', 20, 'bia', 50], [50, 'ana', 30, 'bia', 20], [30, 'ana', 20, 'bia', 9], [2, 'ana', 30, 'bia', 20], ['ana', 30, 'bia', 20, 9]]) {
      expect(paid(parts, { ana: '30', bia: '20' }), parts.join()).toBe(false); for (const [one, other] of [['20', '30'], ['20', '20'], ['30', '30']] as const) expect(paid(parts, { ana: one, bia: other }), `${parts.join()} ${one}/${other}`).toBe(true);
    }
    // A negative figure here is one written with its token. The total to one of them, one of three, and one alone where the message has two.
    expect(paid([50, 30, 'ana', 20, 'bia'], { ana: '50', bia: '20' })).toBe(true); expect(paid([10, 'ana', 10, 'bia', 20], { ana: '10', bia: '20' })).toBe(true); expect(paid([10, 'ana', 20, 'bia', 5, 'caio'], { ana: '10', bia: '5', caio: '5' })).toBe(true); expect(paid([10, 'ana', 20, 'bia'], { ana: '20' })).toBe(true);
    // One written before and the other after: "20 USDC to Bia, and for Ana 10".
    for (const parts of [[-20, 'bia', 'ana', 10], [20, 'bia', 'ana', 10], ['ana', 10, 20, 'bia'], [5, 'caio', 'ana', 10, 20, 'bia']]) { expect(paid(parts, { ana: '10', bia: '20' }), parts.join()).toBe(false); expect(paid(parts, { ana: '20', bia: '10' }), parts.join()).toBe(true); }
    expect(paid(['bia', 20, 10, 'ana'], { bia: '10' })).toBe(false);
    // Nobody's figure: a new amount for one or for all, the amounts apart from the people, the same for two, what was paid before, and what no message writes.
    for (const [parts, typed] of [[[10, 'ana', 20, 'bia', 15, 'ana'], { ana: '15', bia: '20' }], [[-10, 'ana', 20, 'bia', 15], { ana: '15', bia: '15' }], [[-10, 'ana', 20, 'bia', 15], { ana: '15', bia: '20' }], [[10, 'ana', 20, 'bia', -5], { ana: '10', bia: '20' }], [['ana', 'bia', 10, 20], { ana: '10', bia: '20' }], [[10, 20, 'ana', 'bia'], { ana: '10', bia: '20' }],
      [[10, 'ana', 'bia', 20, 'caio'], { ana: '10', bia: '10', caio: '20' }], [[5, 'ana', 10, 20, 'bia'], { ana: '10', bia: '20' }], [['ana', 5, 10], { ana: '10' }], [[30, 'ana', 'bia'], { ana: '15', bia: '15' }], [[10, 'ana'], { ana: '10' }], [[], {}]] as const) expect(paid(parts, typed as Readonly<Record<string, string>>), parts.join()).toBe(false);
  });
});
