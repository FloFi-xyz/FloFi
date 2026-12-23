// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-DEFI-INTELLIGENCE-001 (C04): the days and hours of a sentence as one phrase each, with the "not" and the "or" that are theirs, and nothing of the comparison beside them.
import { describe, expect, it } from 'vitest';
import { timed, type TimeItem } from './condition-times';
import { wordsOf } from './condition-words';

const phrases = (text: string) => timed(wordsOf(text, 'EN').words).flatMap(w => w.k === 'WHEN' ? [{ said: text.slice(w.at, w.end), unclear: w.unclear, items: w.items.map(({ not, days, hours, join }: TimeItem) => ({ not, days, hours: hours && `${hours.from}-${hours.to}`, join })) }] : []);
const kinds = (text: string) => timed(wordsOf(text, 'EN').words).map(w => w.k).join(' ');
const WORK = [1, 2, 3, 4, 5], item = (over: Partial<Record<'not' | 'days' | 'hours' | 'join', unknown>>) => ({ not: false, days: null, hours: null, join: null, ...over });

describe('times', () => {
  it.each<readonly [string, string, readonly unknown[]]>([
    ['if ETH is below $3,000 on weekdays between 9 and 18', 'on weekdays between 9 and 18', [item({ days: WORK, hours: '09:00-18:00' })]],
    ['if ETH is below $3,000 not on weekends', 'not on weekends', [item({ not: true, days: [6, 7] })]],
    ['if ETH is below $3,000 before 9am or after 6pm', 'before 9am or after 6pm', [item({ hours: '00:00-09:00' }), item({ hours: '18:00-24:00', join: 'OR' })]],
    ['if ETH is below $3,000 between 9 and 12 and between 14 and 18', 'between 9 and 12 and between 14 and 18', [item({ hours: '09:00-12:00' }), item({ hours: '14:00-18:00', join: 'AND' })]],
    ['se o ETH estiver abaixo de $3.000 em dias úteis, mas não das 12h às 13h', 'em dias úteis, mas não das 12h às 13h', [item({ days: WORK }), item({ not: true, hours: '12:00-13:00', join: 'BUT' })]],
  ])('%s', (text, said, items) => expect(phrases(text)).toEqual([{ said, unclear: false, items }]));
  it('a "not" beside a comparison that is not whole yet is nobody’s to place', () => expect(phrases('if ETH is not on weekends below $3,000')).toMatchObject([{ unclear: true }]));
  it('the "not" of the comparison stays with it', () => expect(kinds('if ETH is not below $3,000 on weekends')).toBe('IF ASSET NOT CMP NUM WHEN'));
  it('a time that begins the next comparison is not taken by the one before', () => expect(kinds('if ETH is below $3,000 on weekdays or on weekends BTC is below $90,000')).toBe('IF ASSET CMP NUM WHEN OR WHEN ASSET CMP NUM'));
  it('prices stay prices', () => { expect(kinds('if SOL is between 14 and 18')).toBe('IF ASSET RANGE'); expect(kinds('if ETH is below $3,000 and between 14 and 18')).toBe('IF ASSET CMP NUM AND RANGE'); expect(kinds('if ETH is below $3,000, only between 14 and 18')).toBe('IF ASSET CMP NUM COMMA ONLY WHEN'); });
});
