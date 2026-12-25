// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-BITCOIN-WALLET-005 (P05): the rate a person types, never read as another one. */
import { expect, it } from 'vitest';
import { isBitcoinFeeChoice, parseBitcoinFeeRate } from './bitcoin-fee';

it('reads a rate as typed, with a point or a comma, inside the guard', () => {
  for (const [text, rate] of [['1', 1], ['4.5', 4.5], ['4,5', 4.5], [' 12.25 ', 12.25], ['10000', 10_000]] as const) expect(parseBitcoinFeeRate(text), text).toBe(rate);
  for (const text of ['', '0', '0.9', '10001', '-2', '1e3', '5 sats', '1.2.3']) expect(parseBitcoinFeeRate(text), text).toBeNull();
});
it('never takes a thousands separator for a decimal one: "10,000" is not 10 sat/vB', () => {
  for (const text of ['10,000', '1,500', '1.500', '2.125']) expect(parseBitcoinFeeRate(text), text).toBeNull();
});
it('accepts the levels and a number the engine can price exactly, and nothing beside them', () => {
  expect([{ kind: 'LEVEL', level: 'PRIORITY' }, { kind: 'CUSTOM', satPerVbyte: 1.125 }].every(isBitcoinFeeChoice)).toBe(true);
  for (const value of [null, { kind: 'LEVEL', level: 'FAST' }, { kind: 'CUSTOM', satPerVbyte: 0.5 }, { kind: 'CUSTOM', satPerVbyte: '3' }, { kind: 'CUSTOM', satPerVbyte: 3, more: 1 }, []]) expect(isBitcoinFeeChoice(value)).toBe(false);
});
