// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { formatBtc, formatSats, isBitcoinTransferAmount, parseBitcoinAmount, percentOfSats } from './bitcoin-amount';

describe('exact native BTC amounts', () => {
  it('parses BTC with either decimal separator and satoshis with thousands grouping, exactly', () => {
    expect(parseBitcoinAmount('0.001', 'BTC')).toBe('100000');
    expect(parseBitcoinAmount('0,001', 'BTC')).toBe('100000');
    expect(parseBitcoinAmount('1.23456789', 'BTC')).toBe('123456789');
    expect(parseBitcoinAmount('21000000', 'BTC')).toBe('2100000000000000');
    expect(parseBitcoinAmount('10.000', 'SATS')).toBe('10000');
    expect(parseBitcoinAmount('10,000', 'SATS')).toBe('10000');
    expect(parseBitcoinAmount('1 000 000', 'SATS')).toBe('1000000');
    expect(parseBitcoinAmount('546', 'SATS')).toBe('546');
    for (const [text, unit] of [['0.000000001', 'BTC'], ['0', 'BTC'], ['21000001', 'BTC'], ['1.5', 'SATS'], ['10.00', 'SATS'], ['-1', 'BTC'], ['1e3', 'SATS']] as const)
      expect(parseBitcoinAmount(text, unit)).toBeNull();
  });

  it('formats without floating point and computes shares by integer division', () => {
    expect(formatBtc('100000')).toBe('0.001');
    expect(formatBtc(123456789n)).toBe('1.23456789');
    expect(formatBtc('200000000')).toBe('2');
    expect(formatSats('1234567')).toBe('1,234,567');
    expect(percentOfSats('100001', 50)).toBe('50000');
    expect(percentOfSats('3', 33)).toBe('0');
    expect(() => percentOfSats('100', 0)).toThrow('BITCOIN_TRANSFER_AMOUNT_INVALID');
  });

  it('accepts only canonical transfer amount requests', () => {
    expect(isBitcoinTransferAmount({ kind: 'SATS', sats: '1000' })).toBe(true);
    expect(isBitcoinTransferAmount({ kind: 'PERCENT', percent: 50 })).toBe(true);
    for (const value of [{ kind: 'SATS', sats: '0' }, { kind: 'SATS', sats: '01' }, { kind: 'SATS', sats: 1000 }, { kind: 'PERCENT', percent: 101 },
      { kind: 'PERCENT', percent: 12.5 }, { kind: 'SATS', sats: '1', extra: true }, null, 'MAX']) expect(isBitcoinTransferAmount(value)).toBe(false);
  });
});
