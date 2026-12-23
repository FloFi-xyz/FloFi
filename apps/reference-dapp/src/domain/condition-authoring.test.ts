// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-DEFI-INTELLIGENCE-001 (C04): a condition in the person's own words, EN and PT, as the exact expression it says or the exact question it needs. Adversarial sentences come first:
// what a reader must never do is drop, invert, round or add something and look sure. Markets are FloFi's own registry; nothing here reads a network.
import { describe, expect, it } from 'vitest';
import type { ConditionNode, Expression } from '../automations/expression';
import type { Language } from '../i18n/language';
import { answeredRequest, conditionQuestion, conditionSentence, intervalOf, readCondition, readyCondition, registeredMarkets, type ConditionContext, type MarketsRead } from './condition-authoring';

const NOW = Date.parse('2026-12-23T12:00:00Z');
const context = (over: Partial<ConditionContext> = {}): ConditionContext => ({ language: 'EN', timezone: 'UTC', now: NOW, reads: { markets: false, portfolio: false, tokens: false }, owners: [], market: null, ...over });
// ── A short way to write an expression, without the ids ─────────────────────────────────────────────────────────────────────────────────
type Bare = Record<string, unknown>;
const bare = (node: ConditionNode): Bare => { const { id: _id, ...rest } = node as unknown as Bare & { id: string }; void _id;
  return { ...rest, ...rest.node ? { node: bare(rest.node as ConditionNode) } : {}, ...rest.nodes ? { nodes: (rest.nodes as ConditionNode[]).map(bare) } : {} }; };
const SIGNS = { '<': 'LT', '<=': 'LTE', '>': 'GT', '>=': 'GTE' } as const;
type Sign = keyof typeof SIGNS;
const is = (metric: string, subject: unknown, sign: Sign, value: string, more: Bare = {}): Bare => ({ op: 'IS', metric, comparison: SIGNS[sign], value, subject, ...more });
const price = (asset: string, sign: Sign, value: string) => is('PRICE', { asset }, sign, value);
const change = (asset: string, sign: Sign, value: string, reference: string) => is('PRICE_CHANGE', { asset }, sign, value, { reference });
const and = (...nodes: Bare[]): Bare => ({ op: 'AND', nodes }), or = (...nodes: Bare[]): Bare => ({ op: 'OR', nodes }), not = (node: Bare): Bare => ({ op: 'NOT', node }), held = (minutes: number, node: Bare): Bare => ({ op: 'SUSTAINED', minutes, node });
const during = (weekdays: number[], from = '00:00', to = '24:00'): Bare => ({ op: 'DURING', weekdays, from, to });
const WORK = [1, 2, 3, 4, 5], WEEKEND = [6, 7], ALL = [1, 2, 3, 4, 5, 6, 7];
const market = (network: string, protocol: string, symbol: string) => { const found = registeredMarkets(network).filter(item => item.protocolName.toLowerCase().includes(protocol) && item.symbol === symbol); expect(found, `${protocol} ${symbol} on ${network}`).toHaveLength(1); return { kind: 'MARKET', id: found[0]!.id }; };
const AAVE = market('base', 'aave', 'USDC'), AAVE_ARB = market('arbitrum-one', 'aave', 'USDC');
const best = (asset: string, ...networks: string[]) => ({ kind: 'BEST_EXECUTABLE', asset, networks, except: null });
const wallet = { wallet: 'OWNER' };

type Read = readonly [words: string, expected: Bare, every?: number];
const read = (words: string, ctx = context()) => { const reading = readCondition(words, ctx); return { reading, ready: readyCondition(reading, ctx), question: conditionQuestion(reading, { ...ctx, language: reading.language }) }; };
function expression(words: string, ctx = context()): Expression {
  const { ready, question } = read(words, ctx);
  if (!ready.ok) throw new Error(`${words}: ${question?.text ?? ready.message}`);
  return ready.value.expression;
}

describe('adversarial: nothing is dropped, inverted, rounded or added', () => {
  const cases: readonly Read[] = [
    // Negations.
    ['Notify me if ETH does not rise above $4,000', not(price('ETH', '>', '4000'))],
    ['Notify me when ETH is not below $3,000', not(price('ETH', '<', '3000'))],
    ['Notify me when ETH’s price isn’t above $3,000', not(price('ETH', '>', '3000'))],
    ['Me avise se o ETH não estiver acima de $4.000', not(price('ETH', '>', '4000'))],
    ['Me avise se o ETH não subir acima de $4.000 ou o BTC não cair abaixo de $80.000', or(not(price('ETH', '>', '4000')), not(price('BTC', '<', '80000')))],
    ['Notify me if ETH falls below $3,000 or BTC does not stay above $90,000', or(price('ETH', '<', '3000'), not(price('BTC', '>', '90000')))],
    ['Notify me if ETH is above $3,000 but BTC is not above $90,000', and(price('ETH', '>', '3000'), not(price('BTC', '>', '90000')))],
    ['Notify me when neither ETH nor BTC is above $4,000', and(not(price('ETH', '>', '4000')), not(price('BTC', '>', '4000')))],
    ['Me avise quando nem o ETH nem o SOL estiverem acima de $200', and(not(price('ETH', '>', '200')), not(price('SOL', '>', '200')))],
    ['Notify me if not (ETH below $3,000 or BTC below $90,000)', not(or(price('ETH', '<', '3000'), price('BTC', '<', '90000')))],
    ['Notify me if ETH is not between $2,500 and $3,000', not(and(price('ETH', '>=', '2500'), price('ETH', '<=', '3000')))],
    // Unless, a menos que, exceto.
    ['Notify me if ETH falls below $3,000 unless BTC is below $90,000', and(price('ETH', '<', '3000'), not(price('BTC', '<', '90000')))],
    ['Me avise se o ETH cair abaixo de $3.000, a menos que o BTC esteja abaixo de $90.000', and(price('ETH', '<', '3000'), not(price('BTC', '<', '90000')))],
    ['Me avise se o ETH cair abaixo de $3.000, exceto se o BTC estiver abaixo de $90.000', and(price('ETH', '<', '3000'), not(price('BTC', '<', '90000')))],
    ['Notify me if ETH falls below $3,000 unless BTC is below $90,000 or SOL is below $100', and(price('ETH', '<', '3000'), not(or(price('BTC', '<', '90000'), price('SOL', '<', '100'))))],
    ['Me avise se o ETH cair abaixo de $3.000, exceto no fim de semana', and(price('ETH', '<', '3000'), not(during(WEEKEND)))],
    ['Notify me if ETH is below $3,000 and not on Sundays', and(price('ETH', '<', '3000'), not(during([7])))],
    ['Notify me when ETH falls below $3,000 and it is not the weekend', and(price('ETH', '<', '3000'), not(during(WEEKEND)))],
    ['Notify me if ETH is neither above $4,000 nor below $3,000', and(not(price('ETH', '>', '4000')), not(price('ETH', '<', '3000')))],
    ['Me avise quando o ETH deixar de estar acima de $3.000', not(price('ETH', '>', '3000'))],
    // "But only if", "só se": both.
    ['Notify me if ETH falls below $3,000 but only if BTC is above $90,000', and(price('ETH', '<', '3000'), price('BTC', '>', '90000'))],
    ['Me avise se o ETH cair abaixo de $3.000 só se o BTC estiver acima de $90.000', and(price('ETH', '<', '3000'), price('BTC', '>', '90000'))],
    ['Notify me if ETH < 3000 USD && BTC > 90000 USD', and(price('ETH', '<', '3000'), price('BTC', '>', '90000'))],
    // "Or" inside a list, and assets that share one number.
    ['Notify me if ETH, BTC or SOL falls below $100', or(price('ETH', '<', '100'), price('BTC', '<', '100'), price('SOL', '<', '100'))],
    ['Me avise se ETH ou BTC cair abaixo de $3.000', or(price('ETH', '<', '3000'), price('BTC', '<', '3000'))],
    ['Notify me if both ETH and BTC are below $3,000', and(price('ETH', '<', '3000'), price('BTC', '<', '3000'))],
    // Entre, between, and leaving a range.
    ['Notify me if ETH is between $2,500 and $3,000', and(price('ETH', '>=', '2500'), price('ETH', '<=', '3000'))],
    ['Me avise se o ETH ficar entre 2.500 e 3.000 dólares', and(price('ETH', '>=', '2500'), price('ETH', '<=', '3000'))],
    ['Notify me if ETH leaves the range $2,500 to $3,000', or(price('ETH', '<', '2500'), price('ETH', '>', '3000'))],
    ['Me avise se o ETH sair da faixa de $2.500 a $3.000', or(price('ETH', '<', '2500'), price('ETH', '>', '3000'))],
    // Numbers with a comma and a dot, "3k", "90 mil".
    ['Notify me if ETH falls below $3,000.50', price('ETH', '<', '3000.5')],
    ['Me avise se o ETH cair abaixo de 3.000,50 dólares', price('ETH', '<', '3000.5')],
    ['Notify me if ETH falls below $3k and BTC below $90k', and(price('ETH', '<', '3000'), price('BTC', '<', '90000'))],
    ['Me avise se o BTC cair abaixo de 90 mil dólares', price('BTC', '<', '90000')],
    ['Notify me if BTC rises above $1.2 million', price('BTC', '>', '1200000')],
    // Percentages against amounts.
    ['Notify me if ETH falls 5% from $3,000', change('ETH', '<=', '-5', '3000')],
    ['Me avise se o ETH subir 10% a partir de $3.000', change('ETH', '>=', '10', '3000')],
    ['Notify me if BTC is 5% above ETH', is('PRICE_DIFFERENCE', { asset: 'BTC' }, '>=', '5', { right: { asset: 'ETH' } })],
    // Inclusive and exclusive are what was said.
    ['Notify me when ETH is at least $3,000 and at most $4,000', and(price('ETH', '>=', '3000'), price('ETH', '<=', '4000'))],
    ['Notify me if ETH rises to $4,000', price('ETH', '>=', '4000')],
    ['Me avise quando cair abaixo de $3.000 o preço do ETH', price('ETH', '<', '3000')],
    // What is watched is not compared: "watch ETH" never takes the number of the condition after it. It only says where the rest is, when the condition does not.
    ['Watch ETH and tell me when BTC falls below $90,000', price('BTC', '<', '90000')], ['Monitore o ETH e me avise quando o BTC cair abaixo de $90.000', price('BTC', '<', '90000')],
    ['Watch ETH and BTC, and tell me when SOL falls below $100', price('SOL', '<', '100')], ['Watch ETH. Tell me when BTC falls below $90,000', price('BTC', '<', '90000')],
    ['Watch ETH and tell me when ETH falls below $3,000 and BTC falls below $90,000', and(price('ETH', '<', '3000'), price('BTC', '<', '90000'))],
    ['Watch ETH and tell me when the price falls below $3,000', price('ETH', '<', '3000')], ['Watch ETH and tell me when it falls below $3,000', price('ETH', '<', '3000')],
    ['Watch USDC on Aave on Base and tell me when the APY falls below 3%', is('APY', AAVE, '<', '3')], ['Monitore o USDC na Aave na Base e me avise quando o APY cair abaixo de 3%', is('APY', AAVE, '<', '3')],
    ['Watch my wallet and tell me if ETH falls below $3,000', price('ETH', '<', '3000')],
  ];
  it.each(cases.map(item => [item[0], item] as const))('%s', (_, [words, expected]) => { const got = expression(words); expect(bare(got.root)).toEqual(expected); expect(got.checkEveryMinutes).toBe(15); });
});

describe('a word is read where it stands: "not", "both", "or" and the side of a comparison', () => {
  const ETH3 = price('ETH', '<', '3000'), BTC90 = price('BTC', '<', '90000');
  const cases: readonly Read[] = [
    // A "not" of the time is never of the price.
    ['Notify me if ETH is below $3,000 not on weekends', and(ETH3, not(during(WEEKEND)))], ['Notify me if ETH is below $3,000 not on Sundays', and(ETH3, not(during([7])))], ['Notify me if ETH is below $3,000 not between 9am and 6pm', and(ETH3, not(during(ALL, '09:00', '18:00')))],
    ['Me avise se o ETH cair abaixo de $3.000 não aos domingos', and(ETH3, not(during([7])))], ["Notify me if ETH is below $3,000 if it's not the weekend", and(ETH3, not(during(WEEKEND)))], ['Notify me not on weekends if ETH falls below $3,000', and(ETH3, not(during(WEEKEND)))],
    ['Notify me if ETH falls below $3,000 and BTC below $90,000 not on weekends', and(ETH3, BTC90, not(during(WEEKEND)))], ['Me avise se o ETH não estiver abaixo de $3.000 aos domingos', and(not(ETH3), during([7]))],
    ['Notify me if ETH is below $3,000 on weekdays but not between 12 and 13', and(ETH3, during(WORK), not(during(ALL, '12:00', '13:00')))], ['Notify me if ETH is below $3,000 except on weekends between 9 and 18', and(ETH3, not(during(WEEKEND, '09:00', '18:00')))],
    // Two times are alternatives to each other, and the price is of both.
    ['Notify me if ETH is below $3,000 before 9am or after 6pm', and(ETH3, or(during(ALL, '00:00', '09:00'), during(ALL, '18:00', '24:00')))], ['Notify me if ETH is below $3,000 on weekdays or on Saturdays', and(ETH3, during([1, 2, 3, 4, 5, 6]))],
    ['Me avise se o ETH cair abaixo de $3.000 em dias úteis ou aos sábados', and(ETH3, during([1, 2, 3, 4, 5, 6]))], ['Notify me if ETH is below $3,000 on weekdays or if it is Saturday', and(ETH3, during([1, 2, 3, 4, 5, 6]))],
    ['Notify me if ETH is below $3,000 on Mondays between 9 and 12 or on Tuesdays between 14 and 18', and(ETH3, or(during([1], '09:00', '12:00'), during([2], '14:00', '18:00')))],
    // The number may come first.
    ['Notify me when $3,000 is above the ETH price', ETH3], ['Notify me when $3,000 > ETH', ETH3], ['Notify me when $3,000 is below ETH', price('ETH', '>', '3000')], ['Notify me when 90,000 dollars is more than BTC', BTC90], ['Me avise quando $3.000 for maior que o ETH', ETH3],
    ['Notify me when $3,000 is not above ETH', not(ETH3)], ['Notify me when $3,000 is at least the ETH price', price('ETH', '<=', '3000')], ['Notify me when $100 is more than my net worth', is('NET_USD', wallet, '<', '100')], ['Notify me when 3% is below the Aave USDC APY on Base', is('APY', AAVE, '>', '3')],
    // Not both.
    ['Notify me if ETH falls below $3,000 or BTC below $90,000 but not both', and(or(ETH3, BTC90), not(and(ETH3, BTC90)))], ['Me avise se o ETH cair abaixo de $3.000 ou o BTC abaixo de $90.000, mas não os dois', and(or(ETH3, BTC90), not(and(ETH3, BTC90)))],
    ['Me avise se o ETH cair abaixo de $3.000 ou o BTC abaixo de $90.000, mas não ambos', and(or(ETH3, BTC90), not(and(ETH3, BTC90)))],
    ['Notify me if ETH and BTC are not both above $3,000', not(and(price('ETH', '>', '3000'), price('BTC', '>', '3000')))], ['Me avise se o ETH e o BTC não estiverem ambos acima de $3.000', not(and(price('ETH', '>', '3000'), price('BTC', '>', '3000')))],
    ['Notify me if ETH is not both below $3,000 and above $2,000', not(and(ETH3, price('ETH', '>', '2000')))], ['Notify me if ETH and BTC are not both above $3,000 for 2 hours', held(120, not(and(price('ETH', '>', '3000'), price('BTC', '>', '3000'))))],
    ['Notify me if ETH is not below $3,000 but above $2,000', and(not(ETH3), price('ETH', '>', '2000'))],
    ['Me avise se o ETH cair abaixo de $3.000 exceto entre 9h e 18h', and(ETH3, not(during(ALL, '09:00', '18:00')))], ['Notify me if ETH is below $3,000 except after 6pm', and(ETH3, not(during(ALL, '18:00', '24:00')))],
  ];
  it.each(cases.map(item => [item[0], item] as const))('%s', (_, [words, expected]) => expect(bare(expression(words).root)).toEqual(expected));
  it.each<readonly [words: string, needs: readonly string[], options: readonly string[]]>([
    ["Notify me if ETH isn't below $3,000 or above $4,000", ['GROUPING'], ['not (ETH below $3,000 or above $4,000)', "(ETH isn't below $3,000) or (above $4,000)"]],
    ['Me avise se o ETH não estiver abaixo de $3.000 ou acima de $4.000', ['GROUPING'], ['não (ETH estiver abaixo de $3.000 ou acima de $4.000)', '(ETH não estiver abaixo de $3.000) ou (acima de $4.000)']],
    ['Notify me if it is not true that ETH is below $3,000 or BTC is below $90,000', ['GROUPING'], ['not (it is true that ETH is below $3,000 or BTC is below $90,000)', '(it is not true that ETH is below $3,000) or (BTC is below $90,000)']],
    ['Notify me if ETH is below $3,000 on Mondays between 9 and 12 or between 14 and 18', ['SCOPE'], ['on Mondays between 9 and 12 or on Mondays between 14 and 18', 'on Mondays between 9 and 12 or every day between 14 and 18']],
    ['Notify me if ETH falls 5% to $3,000', ['REFERENCE'], ['ETH falls 5% from $3,000', 'ETH falls to $3,000']], ['Me avise se o ETH cair 5% para $3.000', ['REFERENCE'], ['ETH cair 5% a partir de $3.000', 'ETH cair para $3.000']],
  ])('%s: both readings are offered', (words, needs, labels) => {
    const { reading, question } = read(words);
    expect(reading.needs.map(need => need.code)).toEqual(needs); expect(question!.options).toEqual(['1', '2']);
    labels.forEach((label, i) => expect(question!.text).toContain(`\n${i + 1}. ${label}`));
  });
  it('the reading chosen is the one kept', () => {
    const chosen = (words: string, answer: string) => { const { reading, question } = read(words); return bare(expression(answeredRequest({ request: words, needs: reading.needs, ...question! }, answer, context())!.request).root); };
    const either = "Notify me if ETH isn't below $3,000 or above $4,000", ETH4 = price('ETH', '>', '4000');
    expect(chosen(either, '1')).toEqual(not(or(ETH3, ETH4))); expect(chosen(either, '2')).toEqual(or(not(ETH3), ETH4));
    const mondays = 'Notify me if ETH is below $3,000 on Mondays between 9 and 12 or between 14 and 18', first = during([1], '09:00', '12:00');
    expect(chosen(mondays, '1')).toEqual(and(ETH3, or(first, during([1], '14:00', '18:00')))); expect(chosen(mondays, '2')).toEqual(and(ETH3, or(first, during(ALL, '14:00', '18:00'))));
    const target = 'Notify me if ETH falls 5% to $3,000';
    expect(chosen(target, '1')).toEqual(change('ETH', '<=', '-5', '3000')); expect(chosen(target, '2')).toEqual(price('ETH', '<=', '3000')); expect(chosen(target, '$3,150')).toEqual(change('ETH', '<=', '-5', '3150'));
    expect(chosen('Notify me if ETH is below $3,000 between 9 and 12 and between 14 and 18', 'Either of them (or)')).toEqual(and(ETH3, or(during(ALL, '09:00', '12:00'), during(ALL, '14:00', '18:00'))));
    expect(chosen('Notify me if ETH is below $3,000 between 9 and 12 and between 14 and 18', 'yes')).toEqual(and(ETH3, or(during(ALL, '09:00', '12:00'), during(ALL, '14:00', '18:00'))));
    expect(chosen('Notify me if ETH is below $3,000 and between 14 and 18', '14:00 – 18:00')).toEqual(and(ETH3, during(ALL, '14:00', '18:00')));
  });
  it.each([
    ['Notify me if ETH falls below $3,000 and BTC below $90,000, not both', 'not both'], ['Notify me if ETH is not on weekends below $3,000', 'not on weekends'], ['Notify me if ETH is below $3,000 not on weekends and after 6pm', 'not on weekends and after 6pm'],
    ['Notify me if ETH falls below $3,000 not BTC', 'not'], ['Notify me when below ETH is BTC', 'below ETH is BTC'],
  ])('%s: “%s” is said not to be understood', (words, said) => { const { ready, question } = read(words); expect(ready.ok).toBe(false); expect(question!.text).toContain(`“${said}”`); });
  it.each(['Notify me if ETH falls below $3,000 today', 'Notify me today if ETH falls below $3,000', 'Me avise se o ETH cair abaixo de $3.000 hoje', 'Me avise se o ETH cair abaixo de $3.000 ainda hoje', 'Notify me tonight if ETH falls below $3,000'])('%s: an alert has no end, so the day is said to be left out', words => {
    const { ready, question, reading } = read(words);
    expect(ready.ok).toBe(false); expect(reading.odd).toMatchObject([{ kind: 'NOREAD' }]); expect(question!.drop).toHaveLength(1); expect(question!.text).toMatch(/3[,.]000/);
  });
  it('“worth today” is still a price, not a limit of time', () => expect(read('Notify me if ETH falls 5% from what it is worth today').reading.needs.map(need => need.code)).toEqual(['REFERENCE']));
  it('“and” between two times that never meet is asked, and the answer is kept', () => {
    const words = 'Notify me if ETH is below $3,000 on weekdays and above $4,000 on weekends', { reading, question } = read(words); expect(reading.needs.map(need => need.code)).toEqual(['CONNECTIVE']);
    expect(bare(expression(question!.choices[1]!.request).root)).toEqual(or(and(ETH3, during(WORK)), and(price('ETH', '>', '4000'), during(WEEKEND)))); expect(bare(expression(question!.choices[0]!.request).root)).toMatchObject({ op: 'AND' });
  });
  it('a word that turns the rest round is never offered to be left out', () => { for (const words of ['Notify me if ETH is below $3,000 except on Christmas', 'Notify me if ETH is below $3,000 outside 9am to 6pm']) expect(read(words).question!.drop, words).toEqual([]); });
  it('a pair of hours beside a price is never read as dollars', () => {
    for (const words of ['Notify me if ETH is below $3,000 between 9 and 12 and between 14 and 18', 'Me avise se o ETH estiver abaixo de $3.000 das 9 às 12 e das 14 às 18']) { const { reading } = read(words); expect(reading.needs.map(need => need.code), words).toEqual(['TIMES']); expect(JSON.stringify(reading.root)).not.toMatch(/"(?:14|18)"/); }
    expect(read('Notify me if ETH is below $3,000 and between 14 and 18').reading.needs.map(need => need.code)).toEqual(['HOURS']);
  });
  it('a short English alert is read in English', () => { for (const words of ['Warn me BTC < $90,000', 'Ping me BTC < $90,000', 'Message me: BTC < $90,000']) { const got = read(words); expect(got.reading.language, words).toBe('EN'); expect(got.ready, words).toMatchObject({ ok: true }); } });
});

describe('two results, in any order and either language, are never one automation', () => {
  it.each([
    'Buy 10 USDC of ETH on Base if ETH falls below $3,000 or buy 20 USDC if ETH falls below $2,500', 'Buy 10 USDC of ETH on Base if ETH falls below $3,000 and buy 20 USDC of ETH on Base if ETH falls below $2,500', 'Notify me if ETH falls below $3,000 and buy 10 USDC of ETH on Base if ETH falls below $2,500',
    'Buy 10 USDC of ETH on Base if ETH falls below $3,000 or notify me if BTC falls below $90,000', 'Compre 10 USDC de ETH na Base se o ETH cair abaixo de $3.000 e me avise se subir acima de $4.000', 'Compre 10 USDC de ETH na Base se o ETH cair abaixo de $3.000 ou compre 20 USDC se cair abaixo de $2.500',
  ])('%s', words => { const { ready, reading } = read(words); expect(ready.ok).toBe(false); expect(reading.needs.map(need => need.code)).toEqual(['ONE_RESULT']); });
  it.each(['Me avise se o ETH cair abaixo de $3.000 e me avise se o BTC cair abaixo de $90.000', 'Notify me if ETH falls below $3,000 and notify me if BTC falls below $90,000'])('%s: whether both or either is asked', words => {
    const { reading, question } = read(words); expect(reading.needs.map(need => need.code)).toEqual(['CONNECTIVE']);
    expect(bare(expression(question!.choices[0]!.request).root)).toEqual(and(price('ETH', '<', '3000'), price('BTC', '<', '90000'))); expect(bare(expression(question!.choices[1]!.request).root)).toEqual(or(price('ETH', '<', '3000'), price('BTC', '<', '90000')));
  });
});

describe('structure, time, markets and the wallet as a whole', () => {
  const cases: readonly Read[] = [
    ['Notify me if ETH falls below $3,000 and BTC falls below $90,000', and(price('ETH', '<', '3000'), price('BTC', '<', '90000'))],
    ['Me avise se o ETH cair abaixo de $3.000 ou subir acima de $4.000', or(price('ETH', '<', '3000'), price('ETH', '>', '4000'))],
    ['Notify me if ETH falls below $3,000 and BTC below $90,000, or if SOL is below $100', or(and(price('ETH', '<', '3000'), price('BTC', '<', '90000')), price('SOL', '<', '100'))],
    ['Notify me if (ETH is below $3,000 and BTC is below $90,000) or SOL is below $100', or(and(price('ETH', '<', '3000'), price('BTC', '<', '90000')), price('SOL', '<', '100'))],
    ['Me avise se (ETH abaixo de $3.000 ou BTC abaixo de $90.000) e SOL abaixo de $100', and(or(price('ETH', '<', '3000'), price('BTC', '<', '90000')), price('SOL', '<', '100'))],
    ['Notify me when SOL is over $200 while ETH is under $4,000', and(price('SOL', '>', '200'), price('ETH', '<', '4000'))],
    // Sustained.
    ['Notify me if ETH stays below $3,000 for 2 hours', held(120, price('ETH', '<', '3000'))],
    ['Me avise se o ETH ficar abaixo de $3.000 por 2 horas', held(120, price('ETH', '<', '3000'))],
    ['Notify me if ETH is below $3,000 for 2 hours and BTC is below $90,000', and(held(120, price('ETH', '<', '3000')), price('BTC', '<', '90000'))],
    ['Notify me if ETH is below $3,000 and BTC below $90,000, both for 2 hours', held(120, and(price('ETH', '<', '3000'), price('BTC', '<', '90000')))],
    ['Me avise se o ETH cair abaixo de $3.000 por 2 horas e o BTC abaixo de $90.000 por 1 dia', and(held(120, price('ETH', '<', '3000')), held(1440, price('BTC', '<', '90000')))],
    ['Notify me if ETH stays below $3,000 for 10 minutes', held(10, price('ETH', '<', '3000')), 5],
    // Windows.
    ['Notify me if ETH is below $3,000 only on weekdays between 9 and 18', and(price('ETH', '<', '3000'), during(WORK, '09:00', '18:00'))],
    ['Me avise se o ETH cair abaixo de $3.000 só em dias úteis das 9 às 18', and(price('ETH', '<', '3000'), during(WORK, '09:00', '18:00'))],
    ['Notify me if ETH is below $3,000 between 9am and 6pm', and(price('ETH', '<', '3000'), during(ALL, '09:00', '18:00'))],
    ['Notify me on weekdays if ETH falls below $3,000 or BTC falls below $90,000', and(or(price('ETH', '<', '3000'), price('BTC', '<', '90000')), during(WORK))],
    ['Me avise em dias úteis se o ETH cair abaixo de $3.000 ou o BTC cair abaixo de $90.000', and(or(price('ETH', '<', '3000'), price('BTC', '<', '90000')), during(WORK))],
    ['Notify me on weekdays if ETH falls below $3,000', and(price('ETH', '<', '3000'), during(WORK))],
    // The interval is the person's.
    ['Notify me if ETH falls below $3,000, check every 30 minutes', price('ETH', '<', '3000'), 30],
    // A coin and its dollar.
    ['Notify me if USDC loses its peg by more than 1%', is('PEG_DEVIATION', { asset: 'USDC' }, '>', '1')],
    // Yield markets, by protocol, network and asset.
    ['Notify me if the APY of Aave USDC on Base falls below 4%', is('APY', AAVE, '<', '4')],
    ['Me avise se o APY da Aave USDC na Base subir acima de 5,5%', is('APY', AAVE, '>', '5.5')],
    ['Notify me if the Aave USDC APY on Base is 1 point above Aave USDC on Arbitrum', is('APY_DIFFERENCE', AAVE, '>=', '1', { right: AAVE_ARB })],
    ['Notify me when the difference between the Aave USDC APY on Base and on Arbitrum is above 1 point in either direction',
      or(is('APY_DIFFERENCE', AAVE, '>', '1', { right: AAVE_ARB }), is('APY_DIFFERENCE', AAVE, '<', '-1', { right: AAVE_ARB }))],
    ['Notify me if the TVL of Aave USDC on Base falls below $100 million', is('TVL', AAVE, '<', '100000000')],
    ['Notify me if the TVL of Aave USDC on Base falls 20% in 7 days', is('TVL_CHANGE', AAVE, '<=', '-20', { days: 7 })],
    ['Me avise se o APY da Aave USDC na Base cair abaixo de 3% e o TVL cair abaixo de $50 milhões', and(is('APY', AAVE, '<', '3'), is('TVL', AAVE, '<', '50000000'))],
    ['Notify me when the best executable USDC rate on Base and Arbitrum goes above 6%', is('APY', best('USDC', 'arbitrum-one', 'base'), '>', '6')],
    ['Me avise quando a melhor taxa de USDC passar de 6%', is('APY', best('USDC'), '>', '6')],
    ['Notify me when Aave USDC on Base pays less than 3%', is('APY', AAVE, '<', '3')],
    ['Notify me if the APY of Aave USDC on Base is higher than on Arbitrum', is('APY_DIFFERENCE', AAVE, '>', '0', { right: AAVE_ARB })],
    ['Me avise se a Aave USDC na Base render menos que a Aave USDC na Arbitrum', is('APY_DIFFERENCE', AAVE, '<', '0', { right: AAVE_ARB })],
    ['Notify me if the APY of Aave USDC on Base falls 1 point below Aave USDC on Arbitrum', is('APY_DIFFERENCE', AAVE, '<=', '-1', { right: AAVE_ARB })],
    ['Notify me if ETH is below $3,000 from monday to friday', and(price('ETH', '<', '3000'), during(WORK))],
    // The whole wallet, which names nothing in it.
    ['Notify me if my net worth falls below $10,000', is('NET_USD', wallet, '<', '10000')],
    ['Me avise se o meu patrimônio cair abaixo de 10 mil dólares', is('NET_USD', wallet, '<', '10000')],
    ['Me avise se a minha dívida passar de $500', is('DEBT_USD', wallet, '>', '500')],
  ];
  it.each(cases.map(item => [item[0], item] as const))('%s', (_, [words, expected, every]) => {
    const got = expression(words);
    expect(bare(got.root)).toEqual(expected); expect(got.checkEveryMinutes).toBe(every ?? 15);
  });
  it('the sentence FloFi shows says the whole of it, in the language of the message', () => {
    const said = (words: string) => { const { reading, ready } = read(words); return ready.ok ? conditionSentence(ready.value.expression, reading.language, ready.value.timezone) : null; };
    expect(said('Notify me if ETH falls below $3,000 and BTC below $90,000, or if SOL is not above $100')).toBe('If (the ETH price is below $3,000 and the BTC price is below $90,000) or not (the SOL price is above $100).');
    expect(said('Me avise se o ETH ficar abaixo de $3.000 por 2 horas')).toBe('Se o preço de ETH está abaixo de $3.000 em todas as verificações por 2 horas.');
  });
  it('the same words always give the same expression, ids included', () => {
    const words = 'Notify me if ETH falls below $3,000 and BTC below $90,000, or if SOL is below $100 for 2 hours';
    expect(expression(words)).toEqual(expression(words));
    expect(JSON.stringify(expression(words))).toMatch(/"id":"g1".*"id":"c1"/);
  });
  it('a time zone the person names is used; otherwise the one of the surface', () => {
    const zoned = read('Me avise se o ETH cair abaixo de $3.000 só em dias úteis das 9 às 18, horário de Brasília').ready;
    expect(zoned).toMatchObject({ ok: true, value: { timezone: 'America/Sao_Paulo' } });
    expect(read('Notify me if ETH is below $3,000 only on weekdays', context({ timezone: 'Europe/Lisbon' })).ready).toMatchObject({ ok: true, value: { timezone: 'Europe/Lisbon' } });
  });
});

describe('what is missing is asked, all of it in one question', () => {
  type Asked = readonly [words: string, needs: readonly string[], text: string];
  const cases: readonly Asked[] = [
    ['Notify me if ETH falls below 3,000.50', ['USD'], 'FloFi still needs one thing:\n• whether 3,000.50 is in US dollars.'],
    ['Me avise se o ETH cair abaixo de 3000', ['USD'], 'O FloFi ainda precisa de uma coisa:\n• se 3000 está em dólares americanos.'],
    ['Notify me if ETH is below 3k and BTC below 90k', ['USD', 'USD'], 'FloFi still needs:\n• whether 3k is in US dollars.\n• whether 90k is in US dollars.'],
    ['Notify me if ETH falls below R$ 15.000', ['CURRENCY'], 'FloFi still needs one thing:\n• the amount in US dollars in place of R$ 15.000.'],
    ['Me avise se o ETH cair abaixo de €3.000', ['CURRENCY'], 'O FloFi ainda precisa de uma coisa:\n• o valor em dólares americanos no lugar de €3.000.'],
    ['Notify me if ETH falls 5%', ['REFERENCE'], 'FloFi still needs one thing:\n• the US dollar price that “ETH falls 5%” is measured from.'],
    ['Notify me when ETH hits 20% below what it is worth now', ['REFERENCE'], 'FloFi still needs one thing:\n• the US dollar price that “ETH hits 20% below what it is worth now” is measured from.'],
    ['Notify me if ETH falls below 5%', ['MISMATCH'], 'FloFi still needs one thing:\n• a number in the right unit for “ETH falls below 5%”, not 5%.'],
    ['Notify me if ETH falls $200', ['LEVEL'], 'FloFi still needs one thing:\n• the level in “ETH falls $200”, for example “below $3,000”.'],
    ['Notify me if ETH crosses $3,000', ['DIRECTION'], 'FloFi still needs one thing:\n• whether “ETH crosses $3,000” means above or below that value.'],
    ['Notify me if ETH rises below $3,000', ['CONFLICT'], 'FloFi still needs one thing:\n• the direction of “ETH rises below $3,000”, which says two opposite things.'],
    ['Notify me if ETH and BTC fall below $3,000 and $90,000', ['EACH'], 'FloFi still needs one thing:\n• each comparison whole, for example “ETH below $3,000 and BTC below $90,000”.'],
    ['Notify me if ETH falls below $3,000 or $2,500', ['EACH'], 'FloFi still needs one thing:\n• each comparison whole, for example “ETH below $3,000 and BTC below $90,000”.'],
    ['Notify me if ETH, BTC, SOL fall below $100', ['CONNECTIVE'], 'FloFi still needs one thing:\n• whether all of these must be true (and), or any one of them is enough (or).'],
    ['Notify me if ETH falls below $3,000 and BTC below $90,000 or SOL below $100', ['GROUPING'],
      'FloFi still needs one thing:\n• which parts go together.\n1. (ETH falls below $3,000 and BTC below $90,000) or SOL below $100\n2. ETH falls below $3,000 and (BTC below $90,000 or SOL below $100)'],
    ['Notify me if ETH is below $3,000 or above $4,000 for 2 hours', ['SCOPE'],
      'FloFi still needs one thing:\n• what “for 2 hours” applies to.\n1. (ETH is below $3,000 or above $4,000) for 2 hours\n2. ETH is below $3,000 or (above $4,000 for 2 hours)'],
    ['Notify me if the difference between USDC and USDT is above 1%', ['SIDE'],
      'FloFi still needs one thing:\n• which of the two in “difference between USDC and USDT is above 1%” has to be higher. Write it as “A is 1% above B”, or say “in either direction”.'],
    ['Notify me if the Aave USDC APY falls below 4%', ['NETWORK'], 'FloFi still needs one thing:\n• the network of “Aave USDC APY falls below 4%”.'],
    ['Notify me if PEPE falls below $1', ['TOKEN'], 'FloFi still needs one thing:\n• the address and the network of PEPE.'],
    ['Notify me when it’s not above $3,000', ['SUBJECT'], 'FloFi still needs one thing:\n• what “it’s not above $3,000” is about: an asset, a market, or something in your wallet.'],
    // Two results are two automations.
    ['If ETH falls below $3,000, notify me; if BTC falls below $90,000, buy 10 USDC of BTC on Base', ['ONE_RESULT'],
      'FloFi understood: the ETH price is below $3,000 … the BTC price is below $90,000.'],
  ];
  it.each(cases.slice(0, -1).map(item => [item[0], item] as const))('%s', (_, [words, needs, text]) => {
    const { reading, ready, question } = read(words);
    expect(ready.ok).toBe(false); expect(reading.needs.map(need => need.code)).toEqual(needs); expect(question?.text).toBe(text);
  });
  it('two results are never one automation', () => { const { reading, ready } = read(cases.at(-1)![0]); expect(ready.ok).toBe(false); expect(reading.needs.map(need => need.code)).toEqual(['ONE_RESULT']); });
});

describe('a source FloFi does not read is named, and nothing takes its place', () => {
  const cases: readonly (readonly [words: string, said: string, understood: string | null])[] = [
    ['Notify me if volume rises', 'volume', null],
    ['Notify me if ETH rises above $4,000 and volume rises', 'volume', 'the ETH price is above $4,000'],
    ['Me avise se o ETH subir acima de $4.000 e o volume subir', 'volume', 'o preço de ETH está acima de $4.000'],
    ['Notify me if ETH falls below $3,000 and BTC below $90,000, or if gas is below 20 gwei', 'gas', 'the ETH price is below $3,000 and the BTC price is below $90,000'],
    ['Notify me if funding is negative', 'funding', null],
    ['Notify me if social sentiment on ETH falls and ETH is below $3,000', 'social sentiment', 'the ETH price is below $3,000'],
    ['Notify me when the ETH network fee is below $1', 'network fee', null],
    ['Notify me if ETH falls below $3,000 before Friday', 'before Friday', null],
  ];
  it.each(cases)('%s', (words, said, understood) => {
    const { reading, ready, question } = read(words);
    expect(ready.ok).toBe(false);
    expect(reading.odd.map(item => [item.kind, words.slice(...item.said)])).toEqual([['NOREAD', said]]);
    expect(question!.text).toContain(`“${said}”`);
    if (understood) { expect(question!.text).toContain(understood); expect(question!.options).toHaveLength(1); } else expect(question!.options).toEqual([]);
  });
  it('a word FloFi does not know is said, and one beside the subject makes it another subject', () => {
    expect(read('Notify me if ETH falls below $3,000 at 9am').question!.text).toBe('FloFi understood: the ETH price is below $3,000.\nFloFi did not understand “at 9am”. Say that part in other words.');
    // "The ETH hash rate" is not the price of ETH.
    const odd = read('Notify me when the ETH hash rate is below $1');
    expect(odd.reading.root).toBeNull(); expect(odd.question!.text).toBe('FloFi did not understand “hash”. Say that part in other words.');
  });
  it.each([
    ['Notify me if only one of ETH or BTC is below $3,000', 'only one of'], ['Notify me if none of ETH, BTC or SOL is above $100', 'none of'], ['Me avise se nenhum dos dois, ETH e BTC, estiver acima de $3.000', 'nenhum dos dois'], ['Notify me if ETH falls to less than half of $3,000', 'half'], ['Notify me if ETH falls below -$3,000', '-'],
    ['Notify me if the average price of ETH falls below $3,000', 'average'], ['Notify me if ETH is around $3,000', 'around'], ['Notify me if ETH is above $3,000 or not', 'not'],
  ])('%s: without “%s” it would say something else, so it is never offered to be left out', (words, said) => {
    const { ready, question } = read(words);
    expect(ready.ok).toBe(false); expect([`FloFi did not understand “${said}”. Say that part in other words.`, `O FloFi não entendeu “${said}”. Diga essa parte de outro jeito.`]).toContain(question!.text); expect(question!.options).toEqual([]); expect(question!.drop).toEqual([]);
  });
  it('how often or by what it tells is about the alert, and a condition inside another is asked', () => {
    expect(read('Notify me once if ETH falls below $3,000').question!.text).toBe('FloFi understood: the ETH price is below $3,000.\nFloFi cannot check “once”.');
    expect(read('Notify me by email if ETH falls below $3,000').question!.text).toContain('FloFi did not understand “email”.');
    expect(read('Notify me if ETH falls below $3,000 or, if BTC is above $90,000, SOL falls below $100').reading.needs.map(need => need.code)).toEqual(['GROUPING']);
  });
  it('leaving a part out is the person’s own choice, and only what they were shown goes', () => {
    const words = 'Notify me if ETH rises above $4,000 and volume rises', { question, reading } = read(words);
    expect(answeredRequest({ request: words, needs: reading.needs, ...question! }, 'Go on without that', context())).toEqual({ request: words, drop: true });
    expect(answeredRequest({ request: words, needs: reading.needs, ...question! }, 'yes', context())).toBeNull();
    expect(bare(expression(words, context({ skip: question!.drop })).root)).toEqual(price('ETH', '>', '4000'));
  });
  it('"do not notify me when ..." is a refusal, never an alert', () => {
    for (const words of ['Do not notify me when ETH falls below $3,000', 'Não me avise quando o ETH cair abaixo de $3.000']) expect(readCondition(words, context()).refused, words).toBe(true);
  });
});

describe('an answer completes the same request', () => {
  const after = (words: string, ...answers: string[]) => {
    let request = words;
    for (const answer of answers) { const { question, reading } = read(request), next = answeredRequest({ request, needs: reading.needs, ...question! }, answer, context()); expect(next, answer).not.toBeNull(); request = next!.request; }
    return bare(expression(request).root);
  };
  it.each<readonly [string, readonly string[], Bare]>([
    ['Notify me if ETH falls below 3000', ['yes'], price('ETH', '<', '3000')],
    ['Notify me if ETH is below 3k and BTC below 90k', ['In US dollars'], and(price('ETH', '<', '3000'), price('BTC', '<', '90000'))],
    ['Me avise se o ETH cair abaixo de 3000', ['em dólares'], price('ETH', '<', '3000')],
    ['Notify me if ETH falls 5%', ['$3,000'], change('ETH', '<=', '-5', '3000')],
    ['Notify me if ETH crosses $3,000', ['above'], price('ETH', '>', '3000')],
    ['Notify me if ETH, BTC, SOL fall below $100', ['any of them'], or(price('ETH', '<', '100'), price('BTC', '<', '100'), price('SOL', '<', '100'))],
    ['Notify me if ETH falls below $3,000 and BTC below $90,000 or SOL below $100', ['2'], and(price('ETH', '<', '3000'), or(price('BTC', '<', '90000'), price('SOL', '<', '100')))],
    ['Notify me if ETH and BTC or SOL fall below $100', ['the first one'], or(and(price('ETH', '<', '100'), price('BTC', '<', '100')), price('SOL', '<', '100'))],
    ['Notify me if ETH is below $3,000 or above $4,000 for 2 hours', ['2'], or(price('ETH', '<', '3000'), held(120, price('ETH', '>', '4000')))],
    ['Notify me if the Aave USDC APY falls below 4%', ['Base'], is('APY', AAVE, '<', '4')],
  ])('%s + %j', (words, answers, expected) => expect(after(words, ...answers)).toEqual(expected));
  it('a message about something else is not an answer', () => {
    const words = 'Notify me if ETH falls 5%', { question, reading } = read(words);
    for (const text of ['what is the price of ETH?', 'buy 10 USDC of ETH on Base', 'thanks']) expect(answeredRequest({ request: words, needs: reading.needs, ...question! }, text, context()), text).toBeNull();
  });
});

describe('a market is exactly one id of the yield service, or a question', () => {
  const listed = (over: Partial<MarketsRead> = {}): MarketsRead => ({ network: 'base', search: '', markets: [], more: false, complete: true, ...over });
  const morpho = (id: string, note?: string) => ({ id, source: 'DEFILLAMA' as const, protocol: 'morpho-blue', protocolName: 'Morpho Blue', network: 'base', symbol: 'USDC', note: note ?? null });
  const ONE = 'defillama:11111111-1111-4111-8111-111111111111', TWO = 'defillama:22222222-2222-4222-8222-222222222222';
  const words = 'Notify me if the APY of Morpho USDC on Base falls below 4%', surface = (markets?: readonly MarketsRead[]) => context({ reads: { markets: true, portfolio: false, tokens: false }, ...markets ? { facts: { markets } } : {} });
  it('asks the surface to look it up first, then for the provider’s longer list', () => {
    expect(read(words, surface()).reading.lookup).toEqual({ markets: [{ network: 'base', search: '' }], portfolio: false, tokens: [] });
    expect(read(words, surface([listed({ more: true })])).reading.lookup).toEqual({ markets: [{ network: 'base', search: 'morpho' }], portfolio: false, tokens: [] });
  });
  it('one match is that id; two ask which; none says so; an unread list is never an empty one', () => {
    const one = read(words, surface([listed({ markets: [morpho(ONE)] })]));
    expect(one.ready).toMatchObject({ ok: true, value: { expression: { root: { metric: 'APY', subject: { kind: 'MARKET', id: ONE } } } } });
    const two = read(words, surface([listed({ markets: [morpho(ONE, 'Vault A'), morpho(TWO, 'Vault B')] })]));
    expect(two.reading.needs.map(need => need.code)).toEqual(['MARKET']);
    expect(two.question!.text).toContain('1. Morpho Blue · USDC · Vault A\n2. Morpho Blue · USDC · Vault B');
    const picked = answeredRequest({ request: words, needs: two.reading.needs, ...two.question! }, '2', context())!;
    expect(read(picked.request, surface([listed({ markets: [morpho(ONE, 'Vault A'), morpho(TWO, 'Vault B')] })])).ready).toMatchObject({ ok: true, value: { expression: { root: { subject: { id: TWO } } } } });
    expect(read(words, surface([listed()])).question!.text).toContain('another market, because FloFi finds no USDC market of Morpho on Base');
    expect(read(words, surface([listed({ complete: false })])).question!.text).toContain('because FloFi could not read the markets of Base now');
    // A chat that cannot ask the yield service never says that a market does not exist.
    const blind = read(words); expect(blind.reading.needs.map(need => need.code)).toEqual(['MARKET_HERE']); expect(blind.question!.text).toContain('this chat only has Aave, Kamino Lend and Jupiter Lend'); expect(blind.question!.text).not.toContain('finds no');
    expect(read('Notify me if the APY of Aave DOGE on Base falls below 4%').question!.text).toContain('FloFi finds no DOGE market of Aave V3 on Base');
  });
});

describe('the limits of an expression are said, never cut', () => {
  it('more than eight comparisons is refused whole', () => {
    const many = `Notify me if ${Array.from({ length: 9 }, (_, i) => `ETH is below $${3000 - i}`).join(' or ')}`, { ready, reading } = read(many);
    expect(reading.clauses).toBe(9); expect(ready.ok).toBe(false); if (!ready.ok) expect(ready.message).toBeTruthy();
  });
  it('the interval follows a short time only when none was said', () => {
    expect(intervalOf(readCondition('Notify me if ETH stays below $3,000 for 10 minutes', context()))).toBe(5);
    expect(intervalOf(readCondition('Notify me if ETH stays below $3,000 for 10 minutes, check every 10 minutes', context()))).toBe(10);
  });
  it('both languages are read whichever the chat is in', () => {
    for (const language of ['EN', 'PT'] as Language[]) for (const words of ['Notify me if ETH falls below $3,000', 'Me avise se o ETH cair abaixo de $3.000']) expect(bare(expression(words, context({ language })).root), `${language} ${words}`).toEqual(price('ETH', '<', '3000'));
  });
});

describe('words that mean two things are asked, never settled', () => {
  const asked = (words: string, code: string, options: readonly string[]) => { const { reading, ready, question } = read(words); expect(ready.ok, words).toBe(false); expect(reading.needs.map(need => need.code), words).toContain(code); if (options.length) expect(question!.options, words).toEqual(options); return question!; };
  it('"does not stay above X for two hours": all of the time, or as soon as it stops', () => {
    for (const [words, options] of [['Notify me if ETH does not stay above $4,000 for 2 hours', ['The whole time', 'As soon as it stops']], ['Me avise se o ETH não se mantiver acima de $4.000 por 2 horas', ['O tempo todo', 'Assim que deixar']]] as const) {
      const { choices } = asked(words, 'STAYED', options); expect(read(choices[0]!.request).ready, words).toMatchObject({ ok: true, value: { expression: { root: { op: 'SUSTAINED', minutes: 120, node: { op: 'NOT' } } } } }); expect(read(choices[1]!.request).ready, words).toMatchObject({ ok: true, value: { expression: { root: { op: 'NOT', node: { metric: 'PRICE', comparison: 'GT', value: '4000' } } } } });
    }
  });
  it('"by Friday" is an end FloFi\'s alerts do not have, never "on Fridays"', () => { for (const words of ['Notify me if ETH falls below $3,000 by Friday', 'Notify me if ETH falls below $3,000 by the end of the week', 'Notify me if ETH falls below $3,000 by tomorrow']) { const { reading, ready } = read(words); expect(ready.ok, words).toBe(false); expect(reading.odd.map(item => item.kind), words).toContain('NOREAD'); } });
  it('"between 9 and 5" is not a night', () => { for (const words of ['Notify me if ETH is below $3,000 only on weekdays between 9 and 5', 'Notify me if ETH is below $3,000 from 9 to 5']) expect(read(words).ready.ok, words).toBe(false); expect(read('Notify me if ETH is below $3,000 between 9am and 5pm').ready.ok).toBe(true); expect(read('Me avise se o ETH estiver abaixo de $3.000 das 22 às 6').ready.ok).toBe(true); });
  it('a ticker that is also a common word is that token, and its number is never the asset\'s before it', () => {
    for (const words of ['Notify me if SOL falls below $100 or ME falls below $0.50', 'Notify me if ETH falls below $3,000 or MON falls below $0.05', 'Notify me if ETH falls below $3,000 and SUN rises above $1']) asked(words, 'TOKEN', []);
    expect(read('Notify ME if ETH falls below $3,000').ready.ok).toBe(true); expect(read('NOTIFY ME WHEN ETH FALLS BELOW $3,000').ready.ok).toBe(true); expect(read('Notify me if ETH is below $3,000 on MON').ready.ok).toBe(true);
  });
  it('"mil" is a thousand in Portuguese, and in English it is asked', () => { asked('Notify me if the TVL of Aave USDC on Base falls below $100 mil', 'READING', ['$100,000', '$100,000,000']); expect(read('Me avise se o BTC cair abaixo de $90 mil').ready).toMatchObject({ ok: true, value: { expression: { root: { value: '90000' } } } }); });
  it('a side of the peg is not something FloFi compares: it says so, and takes both only when told to', () => {
    for (const words of ['Notify me if USDC falls more than 1% from its peg', 'Me avise se o USDC cair mais de 1% da paridade']) { const { choices } = asked(words, 'PEG_SIDE', []); expect(read(choices[0]!.request).ready, words).toMatchObject({ ok: true, value: { expression: { root: { metric: 'PEG_DEVIATION', comparison: 'GT', value: '1' } } } }); }
  });
});
