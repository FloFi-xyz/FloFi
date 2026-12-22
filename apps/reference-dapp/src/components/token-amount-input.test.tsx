// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { normalizeAmountEntry, sameDecimal } from './token-amount-input';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PriceDifferenceInput, priceDifferenceBps, INVALID_PRICE_DIFFERENCE } from './price-difference-input';

describe('token amount entry formatting without financial parsing', () => {
  it.each([
    ['', ''], ['0', '0'], ['000', '0'], ['005050', '5050'], ['0007', '7'],
    ['0007.0500', '7.0500'], ['0.5', '0.5'], ['0.05', '0.05'], ['000.05', '0.05'],
    ['0.', '0.'], ['.', '0.'], ['.05', '0.05'], ['001.', '1.'], ['1.00', '1.00'],
    ['000123456789012345678901234567890', '123456789012345678901234567890'],
    ['0.0000000000000000001', '0.0000000000000000001'],
  ])('formats %j as %j while preserving every fractional digit', (entered, expected) => {
    expect(normalizeAmountEntry(entered)).toBe(expected);
  });

  it.each(['-1', '+1', '1e2', '01e2', '0x10', ' 007 ', '1..2', 'abc', '1,,5', '1,2.3', '1,234'])('leaves invalid or ambiguous input %j for the existing validator', value => {
    expect(normalizeAmountEntry(value)).toBe(value);
  });
  // BUILD-FLOFI-RELIABILITY-FIX-001 (P03): Portuguese decimal commas are recognized as they are typed (a 1,000x ambiguous "1,234" never is).
  it.each([['0,1', '0.1'], ['0,', '0.'], [',5', '0.5'], ['1,5', '1.5'], ['12,25', '12.25'], ['0,123', '0.123'], ['1,2345', '1.2345'],
    ['1.234,5', '1234.5'], ['1,234.5', '1234.5'], ['1,234,567', '1234567']])('reads the decimal separator of %j as %j', (entered, expected) => {
    expect(normalizeAmountEntry(entered)).toBe(expected);
  });
});

describe('BUILD-FLOFI-PRODUCT-FIX-006 (P03): the typed text stays while its amount is applied', () => {
  it.each([['1.50', '1.5', true], ['1.', '1', false], ['0.10', '0.1', true], ['1', '1', true], ['1.5', '1.51', false], ['10', '1', false], ['', '0', false], ['abc', '1', false]])(
    '%j and %j are the same amount: %s', (typed, applied, same) => { expect(sameDecimal(typed, applied)).toBe(same); });
});

describe('P0 approved UX (boards 04, 16): the card settings\' "Max price difference" input', () => {
  it('the card settings\' percent input shows a limit in percent and hands the form exact basis points, or a value every validator refuses', () => {
    const html = renderToStaticMarkup(createElement(PriceDifferenceInput, { bps: '50', onBpsChange: () => undefined, 'aria-label': 'Cross-chain max price difference (%)' }));
    expect(html).toContain('value="0.5"'); expect(html).toContain('inputMode="decimal"'); expect(html).not.toContain('bps');
    expect(['0.5', '1', '3.01', '0.01'].map(priceDifferenceBps)).toEqual(['50', '100', '301', '1']);
    for (const invalid of ['', '0.125', 'abc', '-1']) expect(priceDifferenceBps(invalid)).toBe(INVALID_PRICE_DIFFERENCE);
  });
});
