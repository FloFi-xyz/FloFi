// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-DEFI-INTELLIGENCE-001 (C04): a message about the condition on screen changes that part and no other, or asks. The whole sentence is compared, so a lost part shows.
import { describe, expect, it } from 'vitest';
import type { AutomationInput } from '../automations/definition';
import { conditionSentence, readCondition, readyCondition, type ConditionContext } from './condition-authoring';
import { editCondition, expressionOfInput, withExpression, type PriceTrigger } from './condition-edit';

const ctx: ConditionContext = { language: 'EN', timezone: 'UTC', now: Date.parse('2026-12-23T12:00:00Z'), reads: { markets: false, portfolio: false, tokens: false }, owners: [], market: null };
const limits = { maxAmountPerExecution: null, maxAmountPerPeriod: null, maxOccurrencesPerPeriod: null, cooldownMinutes: 0, maxSlippageBps: null };
function shown(words: string): PriceTrigger {
  const ready = readyCondition(readCondition(words, ctx), ctx);
  if (!ready.ok) throw new Error(words);
  return { version: 1, kind: 'PRICE_TRIGGER', name: 'Alert', timezone: ready.value.timezone, expression: ready.value.expression, action: null, limits, expiresAt: null } as PriceTrigger;
}
const sentence = (input: AutomationInput) => conditionSentence(expressionOfInput(input as PriceTrigger), 'EN', input.kind === 'PRICE_TRIGGER' ? input.timezone : 'UTC');
/** The new whole sentence, the question, or null. */
const say = (input: PriceTrigger, message: string): string | null => { const edit = editCondition(input, message, ctx); return !edit ? null : edit.kind === 'EDITED' ? sentence(edit.input) : edit.kind === 'ASK' ? `? ${edit.question.text.split('\n')[0]}` : 'LOOKUP'; };

const ONE = shown('Notify me if ETH falls below $3,000'), THREE = shown('Notify me if ETH falls below $3,000 and BTC falls below $90,000 and SOL is below $100');
const NESTED = shown('Notify me if (ETH is below $3,000 and BTC is below $90,000) or SOL is below $100'), TIMED = shown('Notify me if ETH is not above $4,000 for 2 hours, only on weekdays');
const A = 'the ETH price is below $3,000', B = 'the BTC price is below $90,000', C = 'the SOL price is below $100';

describe('one comparison', () => {
  it.each([
    ['make it 2,800', 'If the ETH price is below $2,800.'], ['change it to 2800', 'If the ETH price is below $2,800.'], ['muda para $2.800,00', 'If the ETH price is below $2,800.'], ['make it above $4,000', 'If the ETH price is above $4,000.'],
    ['and BTC below 90 thousand', `If ${A} and ${B}.`], ['ou o BTC abaixo de 90 mil', `If ${A} or ${B}.`], ['add BTC below $90,000 with or', `If ${A} or ${B}.`],
    ['for 2 hours', `If ${A} at every check for 2 hours.`], ['por 2 horas', `If ${A} at every check for 2 hours.`], ['only on weekdays between 9 and 18', `If ${A} and (the time is from 09:00 to 18:00, Mon, Tue, Wed, Thu, Fri (UTC)).`],
  ])('%s', (message, expected) => expect(say(ONE, message)).toBe(expected));
  it.each([
    ['add BTC below 90 thousand', '? Should all of these be true (and), or is any one of them enough (or)?'], ['make it 5%', `? Which part should change? The condition is: If ${A}.`], ['muda para 2.800', '? Which number is 2.800?'],
    ['remove the ETH condition', '? That is the only condition of this alert. Dismiss the proposal instead, or say what it should be.'], ['and gas below 20 gwei', '? FloFi cannot check “gas”.'],
    ['troca o e por ou', `? There is only one comparison: If ${A}.`],
  ])('%s is asked', (message, expected) => expect(say(ONE, message)).toBe(expected));
  it.each(['make it better', 'what is the price of ETH?', 'buy 10 USDC of ETH on Base', 'thanks', 'Notify me if SOL falls below $100'])('%s is about something else', message => expect(say(ONE, message)).toBeNull());
  it('the time zone and the interval change alone', () => {
    const zoned = editCondition(ONE, 'use São Paulo time', ctx), often = editCondition(ONE, 'check every 30 minutes', ctx);
    expect(zoned).toMatchObject({ kind: 'EDITED', input: { timezone: 'America/Sao_Paulo', expression: ONE.expression } });
    expect(often).toMatchObject({ kind: 'EDITED', input: { expression: { ...ONE.expression, checkEveryMinutes: 30 } } });
  });
});
describe('a new comparison in place of a denied one', () => {
  const NOT_ABOVE = shown('Notify me if ETH is not above $4,000');
  it('replaces it whole: its "not" was about the old one', () => { expect(say(NOT_ABOVE, 'make it below $3,500')).toBe('If the ETH price is below $3,500.'); expect(say(NOT_ABOVE, 'muda para abaixo de $3.500')).toBe('If the ETH price is below $3,500.'); });
  it('a new number alone keeps it, and one on the same side is asked', () => { expect(say(NOT_ABOVE, 'make it 3,900')).toBe('If not (the ETH price is above $3,900).'); expect(say(NOT_ABOVE, 'make it above $4,500')).toMatch(/^\? Which part should change/); });
  it('and so is one under a "not" of more than itself', () => {
    const root = NOT_ABOVE.expression!.root as unknown as { readonly node: object }, held = { ...NOT_ABOVE, expression: { ...NOT_ABOVE.expression!, root: { op: 'NOT', id: 'n', node: { op: 'SUSTAINED', id: 's', minutes: 120, node: root.node } } } } as unknown as PriceTrigger;
    expect(sentence(held)).toBe('If not (the ETH price is above $4,000 at every check for 2 hours).'); expect(say(held, 'make it below $3,500')).toMatch(/^\? Which part should change/); expect(say(held, 'make it 3,900')).toContain('$3,900 at every check for 2 hours');
  });
});

describe('a step, a bare value and everything said beside it', () => {
  it.each([
    ['raise it by $100', 'If the ETH price is below $3,100.'], ['lower it by $200', 'If the ETH price is below $2,800.'], ['aumenta em 100', 'If the ETH price is below $3,100.'], ['reduz em 0,5', 'If the ETH price is below $2,999.50.'],
    ['raise it to $3,200', 'If the ETH price is below $3,200.'], ['baixa para 2800', 'If the ETH price is below $2,800.'],
  ])('%s', (message, expected) => expect(say(ONE, message)).toBe(expected));
  it.each([['raise it $100', '$3,100', '$100'], ['baixa 200', '$2,800', '$200']])('%s: by that much or to it is asked, and each answer is that one', (message, by, to) => {
    const edit = editCondition(ONE, message, ctx); if (edit?.kind !== 'ASK') throw new Error(JSON.stringify(edit));
    expect(edit.question.text).toMatch(/^Should it change by .* or to /); expect(edit.question.choices.map(choice => say(ONE, choice.request))).toEqual([`If the ETH price is below ${by}.`, `If the ETH price is below ${to}.`]);
  });
  it('a step is of the comparison named, and the others stay', () => expect(say(THREE, 'raise ETH by $100')).toBe(`If the ETH price is below $3,100 and ${B} and ${C}.`));
  it('a step that leaves no level, or one in percent, is asked', () => { for (const message of ['lower it by $3,000', 'raise it by 5%']) expect(say(ONE, message), message).toMatch(/^\?/); });
  it('“by $50” alone is a step nobody placed, and “add for 2 hours” is of the whole condition', () => { expect(say(ONE, 'by $50')).toMatch(/^\? Which part/); expect(say(ONE, 'add for 2 hours')).toBe(`If ${A} at every check for 2 hours.`); });
  it('how often and which time zone change with the value', () => {
    expect(editCondition(ONE, 'make it 2800 every hour', ctx)).toMatchObject({ kind: 'EDITED', input: { timezone: 'UTC', expression: { checkEveryMinutes: 60, root: { value: '2800' } } } });
    expect(editCondition(ONE, 'make it 2800 and check every 5 minutes', ctx)).toMatchObject({ kind: 'EDITED', input: { expression: { checkEveryMinutes: 5, root: { value: '2800' } } } });
    expect(editCondition(ONE, 'make it $2,800 New York time', ctx)).toMatchObject({ kind: 'EDITED', input: { timezone: 'America/New_York', expression: { checkEveryMinutes: 15, root: { value: '2800' } } } });
  });
  it('once something else was answered, a bare number is not about the proposal and an unclear message is left alone', () => {
    for (const message of ['2', '5', '100', '$20', '2024', 'ETH 2800', 'and above 5%', 'make it 5%']) expect(editCondition(ONE, message, ctx, undefined, false), message).toBeNull();
    expect(editCondition(ONE, 'make it 2,800', ctx, undefined, false)).toMatchObject({ kind: 'EDITED' });
  });
  it.each(['add 100 USDC to Aave on Base', 'add liquidity to ETH/USDC on Base', 'add 100 USDC to my Aave position on Base', 'add 10 USDC', 'make a table of the best yields', 'and what about markets that pay more than 5% on USDC', 'add an alert for BTC below $90,000'])('%s is not a change to it', message => expect(say(ONE, message)).toBeNull());
  it('the days stay when only the hours are said, and a day left out is one more part', () => {
    const days = shown('Notify me if ETH is below $3,000 only on weekdays');
    expect(say(days, 'only between 9 and 18')).toBe(`If ${A} and (the time is from 09:00 to 18:00, Mon, Tue, Wed, Thu, Fri (UTC)).`);
    expect(say(days, 'not on Mondays')).toBe(`If ${A} and (the time is from 00:00 to 24:00, Mon, Tue, Wed, Thu, Fri (UTC)) and not (the time is from 00:00 to 24:00, Mon (UTC)).`);
  });
});
describe('several comparisons: the rest is never lost', () => {
  it.each([
    [THREE, 'make ETH 2,800', `If the ETH price is below $2,800 and ${B} and ${C}.`], [THREE, 'muda o BTC para 85 mil', `If ${A} and the BTC price is below $85,000 and ${C}.`], [THREE, 'ETH above 4000', `If the ETH price is above $4,000 and ${B} and ${C}.`],
    [THREE, 'tira a condição do SOL', `If ${A} and ${B}.`], [THREE, 'remove the $100 one', `If ${A} and ${B}.`], [THREE, 'troca o e por ou', `If ${A} or ${B} or ${C}.`], [THREE, 'use or instead of and', `If ${A} or ${B} or ${C}.`],
    [THREE, 'ETH for 2 hours', `If (${A} at every check for 2 hours) and ${B} and ${C}.`], [THREE, 'or USDC below $0.99', `If (${A} and ${B} and ${C}) or the USDC price is below $0.99.`],
    [NESTED, 'make SOL 90', `If (${A} and ${B}) or the SOL price is below $90.`], [NESTED, 'remove BTC', `If ${A} or ${C}.`],
    [TIMED, 'make it 4,200', 'If ((not (the ETH price is above $4,200)) at every check for 2 hours) and (the time is from 00:00 to 24:00, Mon, Tue, Wed, Thu, Fri (UTC)).'],
    [TIMED, 'por 3 horas', 'If ((not (the ETH price is above $4,000)) at every check for 3 hours) and (the time is from 00:00 to 24:00, Mon, Tue, Wed, Thu, Fri (UTC)).'],
    [TIMED, 'remove the 2 hours', 'If not (the ETH price is above $4,000) and (the time is from 00:00 to 24:00, Mon, Tue, Wed, Thu, Fri (UTC)).'],
  ] as const)('%#: %s', (input, message, expected) => expect(say(input, message)).toBe(expected));
  it('a number that could be of any of them asks which, and the answer changes that one', () => {
    const edit = editCondition(THREE, 'make it 2,800', ctx);
    expect(edit).toMatchObject({ kind: 'ASK', question: { options: ['1', '2', '3'] } });
    if (edit?.kind === 'ASK') { expect(edit.question.text).toBe(`Which one do you mean?\n1. ${A}\n2. ${B}\n3. ${C}`); expect(say(THREE, edit.question.choices[0]!.request)).toBe(`If the ETH price is below $2,800 and ${B} and ${C}.`); }
  });
  it('an asset that is not there is asked about, never put in place of another', () => {
    for (const message of ['remove DOGE', 'remove USDC', 'make USDC 2']) expect(say(THREE, message), message).toMatch(/^\? Which part should change\?/);
  });
});
describe('a move from a price', () => {
  const moved = shown('Notify me if ETH falls 5% from $3,000');
  it.each([['make it 10%', 'If the ETH price is at least 10% below $3,000.'], ['from $2,900', 'If the ETH price is at least 5% below $2,900.']])('%s', (message, expected) => expect(say(moved, message)).toBe(expected));
  it('a plain number may be either, so it is asked', () => expect(say(moved, 'make it 2,900')).toMatch(/^\? Which part/));
});
describe('the form of a proposal is kept', () => {
  const legacy = { version: 1, kind: 'PRICE_TRIGGER', name: 'ETH Price trigger', timezone: 'UTC', condition: { asset: 'ETH', type: 'PRICE_BELOW', threshold: '3000', checkEveryMinutes: 15 },
    action: { kind: 'ROUTE', asset: 'ETH', side: 'BUY', network: 'base', amount: '10', slippageBps: 100 }, limits: { ...limits, maxAmountPerExecution: '10' }, expiresAt: null } as unknown as PriceTrigger;
  it('one price stays one price, with its trade and limits as they were', () => {
    const edit = editCondition(legacy, 'make it 2,800', ctx);
    expect(edit).toEqual({ kind: 'EDITED', input: { ...legacy, condition: { asset: 'ETH', type: 'PRICE_BELOW', threshold: '2800', checkEveryMinutes: 15 } } });
  });
  it('a second comparison makes it an expression, and the trade stays', () => {
    const edit = editCondition(legacy, 'and BTC below $90,000', ctx);
    expect(edit).toMatchObject({ kind: 'EDITED', input: { action: legacy.action, limits: legacy.limits, expression: { root: { op: 'AND' } } } });
    if (edit?.kind === 'EDITED') { expect('condition' in edit.input).toBe(false); expect(sentence(edit.input)).toBe(`If ${A} and ${B}.`); }
  });
  it('the amount of the trade is not a level of the price', () => expect(editCondition(legacy, 'make it 20 USDC', ctx)).toMatchObject({ kind: 'EDITED', input: { condition: legacy.condition, action: { amount: '20' }, limits: { maxAmountPerExecution: '20' } } }));
  it('what is written back is what was read', () => expect(withExpression(legacy, expressionOfInput(legacy), 'UTC')).toEqual(legacy));
});
