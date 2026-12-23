// SPDX-License-Identifier: AGPL-3.0-only
// Owner request of 2026-12-23: an hour said in Telegram is on the person's own clock, and every automation card offers UTC.
import { describe, expect, it } from 'vitest';
import type { AutomationInput } from '../automations/definition';
import { CARD_TIME_ZONES, clockOf, clocksIn, clockWritten, hourSaid, hoursRead, inOwnWords, inTimeZone, onOwnClock, OWN_CLOCK_ZONE, saysHours, timeZoneOf, withoutClocks, withoutHours } from './automation-zone';
import { validTimeZone } from '../automations/schedule';
import { clocksNamed, zonePhrase } from './condition-words';

const report: AutomationInput = { version: 1, kind: 'DAILY_WATCH', name: 'BTC', schedule: { frequency: 'DAILY', weekday: null, time: '09:00', timezone: 'UTC' }, watch: { assets: ['BTC'] }, expiresAt: null };
const limits = { maxAmountPerExecution: null, maxAmountPerPeriod: null, maxOccurrencesPerPeriod: null, cooldownMinutes: 0, maxSlippageBps: null };
const alert = (hours: boolean): AutomationInput => { const price = { op: 'IS', id: 'c1', metric: 'PRICE', comparison: 'LT', value: '3000', subject: { asset: 'ETH' } } as const;
  return { version: 1, kind: 'PRICE_TRIGGER', name: 'ETH', timezone: 'UTC', action: null, limits, expiresAt: null, expression: { version: 1, checkEveryMinutes: 15,
    root: hours ? { op: 'AND', id: 'g1', nodes: [price, { op: 'DURING', id: 'c2', weekdays: [1, 2, 3, 4, 5], from: '09:00', to: '18:00' }] } : price } } as unknown as AutomationInput; };

describe('the clock of an automation', () => {
  it('moves to another zone with the same hour, and nothing else of it changes', () => {
    expect(timeZoneOf(report)).toBe('UTC'); expect(timeZoneOf(alert(true))).toBe('UTC');
    expect(inTimeZone(report, 'America/Sao_Paulo')).toEqual({ ...report, schedule: { ...report.schedule, timezone: 'America/Sao_Paulo' } });
    expect(inTimeZone(alert(true), 'Europe/Lisbon')).toEqual({ ...alert(true), timezone: 'Europe/Lisbon' });
  });
  it('matters only where an hour or a day is said', () => expect([report, alert(true), alert(false)].map(saysHours)).toEqual([true, true, false]));
  it('is offered by name on every card, UTC included', () => expect(CARD_TIME_ZONES).toEqual([{ value: 'America/Sao_Paulo', label: 'Brazil' }, { value: 'Europe/Lisbon', label: 'Lisbon' }, { value: 'UTC', label: 'UTC' }]));
});
describe('a chat that knows no time zone', () => {
  it('says the hours are the person’s own, on a clock that is a zone and never the UTC they ask for', () => {
    expect(validTimeZone(OWN_CLOCK_ZONE)).toBe(true); expect(OWN_CLOCK_ZONE).not.toBe('UTC'); expect(onOwnClock(report)).toBe(false); expect(onOwnClock(inTimeZone(report, OWN_CLOCK_ZONE))).toBe(true);
    expect(inOwnWords(`every day at 09:00 (${OWN_CLOCK_ZONE}).`, 'EN')).toBe('every day at 09:00 (your time zone).'); expect(inOwnWords(`todos os dias às 09:00 (${OWN_CLOCK_ZONE}).`, 'PT')).toBe('todos os dias às 09:00 (seu fuso).');
    expect(inOwnWords(`às 9h, ${OWN_CLOCK_ZONE}`, 'PT')).toBe('às 9h, seu fuso'); for (const text of ['às 09:00 (America/Sao_Paulo).', 'às 09:00 (UTC).']) expect(inOwnWords(text, 'PT')).toBe(text);
  });
});
describe('the clock a request names', () => {
  const BRAZIL = 'America/Sao_Paulo';
  it.each([[['todo dia às 9h UTC'], 'UTC'], [['every day at 9am GMT'], 'UTC'], [['9h UTC', 'muda para 10h'], 'UTC'], [['todo dia às 9h no horário de Brasília'], BRAZIL], [['9h UTC', 'melhor no meu horário'], null], [['9h UTC', 'no horário de Lisboa'], 'Europe/Lisbon'],
    [['no meu fuso, não em UTC'], null], [['às 9h, não quero UTC'], null], [['at 9am my time'], null], [['no meu fuso', 'pode ser em UTC'], 'UTC'], [['9h GMT-3'], BRAZIL], [['9h UTC+0'], 'UTC'], [['9h GMT +00:00'], 'UTC'], [['9h WET'], 'Europe/Lisbon'],
    // Only a "not" right before the zone refuses it.
    [['todo dia sem falta às 9h UTC'], 'UTC'], [['every day without fail at 9:00 UTC'], 'UTC'], [['todo dia, não esquece: 9h UTC'], 'UTC'], [['every day, not later than 9:00 UTC'], 'UTC'], [['every day without asking, 9:00 UTC'], 'UTC'],
    [['every day at 9:00 UTC, not my time zone'], 'UTC'], [['every day at 9am, not London time'], null], [['at 9am London time, not UTC'], 'Europe/London'], [['às 9h em vez de UTC, horário de Lisboa'], 'Europe/Lisbon'],
    [['às 9 da noite de Brasília'], BRAZIL], [['at 9 at night in London'], 'Europe/London']] as const)('%j: %s', (messages, zone) => expect(clockOf(messages, null)).toEqual({ zone }));
  it('is none where no message names one, and unclear where FloFi has no name for it', () => {
    for (const messages of [[], ['todo dia às 9h'], ['às 9h de Manaus'], ['hora de comprar']]) expect(clockOf(messages, '09:00'), String(messages)).toBeNull();
    for (const said of ['9h GMT-5', 'às 9h UTC+1', 'at 9am UTC-5', '9h (GMT+05:30)']) expect(clockOf([said], '09:00'), said).toBe('UNCLEAR');
  });
  it('of two in one message is the one beside the hour', () => {
    const said = 'todo dia às 12h UTC (9h no meu horário)';
    expect(clockWritten(said)?.time).toBe('12:00'); expect(clockOf([said], '12:00')).toEqual({ zone: 'UTC' }); expect(clockOf([said], '09:00')).toEqual({ zone: null }); expect(clockOf([said], '10:00')).toBe('UNCLEAR'); expect([...hoursRead(said)!]).toEqual(['12:00', '09:00']);
    const turned = 'às 9h no meu horário (12h UTC)'; expect(clockWritten(turned)?.time).toBe('09:00'); expect(clockOf([turned], '09:00')).toEqual({ zone: null }); expect(clockOf([turned], '12:00')).toEqual({ zone: 'UTC' });
    expect(clockOf([said, '9h'], '09:00')).toEqual({ zone: null }); expect(clockWritten('às 9h e às 21h UTC')?.time).toBeNull();
  });
  it('is said in more than one way, and FloFi can say it again', () => {
    for (const said of ['GMT-3', 'às 9h GMT-3', 'às 9h UTC-3', 'às 9h (GMT-03:00)', 'às 9h de Brasília', 'às 9h (Brasília)', 'às 9 horas no Brasil', '9am, São Paulo time']) expect(clocksNamed(said).map(({ zone }) => zone), said).toEqual([BRAZIL]);
    expect(clocksNamed('at 9am London')[0]?.zone).toBe('Europe/London'); expect(clocksNamed('às 9h em Portugal')[0]?.zone).toBe('Europe/Lisbon'); expect(clocksNamed('às 9h, horário de Brasília')).toEqual([{ zone: BRAZIL, at: 7, end: 26, refused: false }]);
    for (const zone of [BRAZIL, 'Europe/Lisbon', 'Europe/London', 'UTC']) expect(clocksNamed(zonePhrase(zone)!)[0]?.zone).toBe(zone); expect(zonePhrase('Asia/Kathmandu')).toBeNull();
  });
  it('and its hours leave a message in place', () => {
    const said = 'cbBTC às 9h de Brasília, não UTC'; expect(withoutClocks(said)).toBe(`cbBTC às 9h${' '.repeat(12)}, ${' '.repeat(7)}`); expect(withoutHours(said)).toBe('cbBTC às    de Brasília, não UTC');
  });
});
describe('an hour as people write it', () => {
  it.each([['às 9h', '09:00'], ['às 9h da manhã', '09:00'], ['às 9hs da noite', '21:00'], ['18 hrs', '18:00'], ['às 8h da noite', '20:00'], ['8 da noite', '20:00'], ['às 8 horas da noite', '20:00'], ['às 8 e meia da noite', '20:30'], ['às 8 e quinze', '08:15'], ['às 8h30 da noite', '20:30'],
    ['às 8:30 da noite', '20:30'], ['às 15h30, por favor', '15:30'], ['às 12h30 da tarde', '12:30'], ['ao meio-dia', '12:00'], ['meio-dia e meia', '12:30'], ['à meia-noite', '00:00'], ['às 12 da noite', '00:00'], ['às 12h30 da noite', '00:30'], ['às 3 da tarde', '15:00'], ['às 3 da madrugada', '03:00'],
    ['às 20h da noite', '20:00'], ['at 8 in the morning', '08:00'], ['at 8 in the evening', '20:00'], ['at 9 at night', '21:00'], ['at 12 at night', '00:00'], ['at 12am', '00:00'], ['at 12pm', '12:00'], ['at noon', '12:00'], ['at 12 midnight', '00:00'], ['at 9:30pm', '21:30'], ['at 8 p.m.', '20:00'],
    ['at half past 8 in the evening', '20:30'], ['quarter to 9 pm', '20:45'], ['at 9 e 10 USDC', '09:00'],
    ['às 18:00h', '18:00'], ['às 18:00hs', '18:00'], ['ÀS 18:00H', '18:00'], ['às 18:30 h', '18:30'], ['às 9h30min', '09:30'], ['às 9h30m', '09:30'], ['às 9h 30min', '09:30'], ['às 9h 30', '09:30'], ['às 18h30min da tarde', '18:30'], ['às 9hr', '09:00'], ['às 9h 10 USDC de BTC', '09:00'],
    ['às 9 e 30', '09:30'], ['às 8 e 30 da noite', '20:30'], ['às 8h e 30min', '08:30'], ['às 8 horas e 30 minutos', '08:30'], ['às 20h e 15 min', '20:15'], ['às 8h à noite', '20:00'], ['às 8 de noite', '20:00'], ['às 3h de tarde', '15:00'], ['às 9h pela manhã', '09:00'], ['às 7h da noitinha', '19:00'],
    ['à noite às 8h', '20:00'], ['de noite, às 8', '20:00'], ['à tarde, às 3', '15:00'], ['toda noite às 9h', '21:00'], ['every evening at 8', '20:00'], ['in the afternoon at 3', '15:00'], ['at 9 tonight', '21:00'], ['boa noite, às 9h', '09:00'], ['good evening, at 9', '09:00'], ['às 24h', '00:00'],
    ['variação de 24h, todo dia às 9', '09:00'], ['às 9h30, mas só isso', '09:30'], ['muda das 9h para as 10h', '10:00'], ['às 9h, 9h em ponto', '09:00'], ['às 9h (GMT-03:00)', '09:00'], ['às 9h UTC-3', '09:00'],
    ['às 9, à noite', '21:00'], ['9h, de noite', '21:00'], ['às 9 toda noite', '21:00'], ['às 9 (da noite)', '21:00'], ['at 9, at night', '21:00'], ['at 9 every night', '21:00'], ['às 9h – de manhã', '09:00'], ['às 9h todo dia de manhã', '09:00'], ['10 USDC de NIGHT todo dia às 9h', '09:00'], ['às 9h, NIGHT na Base', '09:00'], ['às 21h todo dia, à noite', '21:00'], ['às 9h, tenha uma boa noite', '09:00']])('%s', (said, time) => expect(clockWritten(said)?.time).toBe(time));
  it('that can be two, or is none, has no time', () => { for (const said of ['às 12h da manhã', 'at 2 at night', 'at 12 in the evening', 'às 25h', 'at 14pm', 'às 9 e 18', 'às 10 pras 9', 'às 15 para as 9', 'quinze para as 9', 'muda das 10 para as 9', 'às 9h e às 18h', 'at 10am instead of 9am', 'às 9h todo dia, sempre à noite', 'every day at 9, always at night', 'at 20 to 9', 'at 10 past 9', 'at 10 minutes past 9', 'every day from 9am to 5pm']) expect(clockWritten(said), said).toMatchObject({ time: null }); });
  it('is none where the number is something else', () => { for (const said of ['$15', '10 USDC', 'at 10 USDC', 'às 5 dólares', 'a cada 2 horas', '5%', 'compre 10', 'at 1.5', 'a 20 dólares', 'nas últimas 24h', 'at 9.30']) expect(clockWritten(said), said).toBeNull(); });
  it('says where it stands, each one once', () => { expect(clocksIn('das 9h às 18h30').map(({ at, end, time }) => [at, end, time])).toEqual([[4, 6, '09:00'], [10, 15, '18:30']]); expect(clocksIn('at 12 noon')).toHaveLength(1); });
  it('takes the place of another one, or is one of two', () => {
    expect(hourSaid('10am instead of 9am', '09:00')).toEqual({ time: '10:00' }); expect(hourSaid('de 9h para 10h', '09:00')).toEqual({ time: '10:00' }); expect(hourSaid('from 9am to 10am', '09:00')).toEqual({ time: '10:00' }); expect(hourSaid('muda o valor', '09:00')).toBeNull();
    for (const [said, time] of [['10am instead of 9am', '10:00'], ['às 10h em vez de 9h', '10:00'], ['em vez das 9h, às 10h', '10:00'], ['instead of 9am, 10am', '10:00'], ['muda das 9h para as 10h', '10:00'], ['de 9h pra 10h', '10:00'], ['change it from 9am to 10am', '10:00'], ['às 9h, 9h em ponto', '09:00'], ['às 9h', '09:00']] as const) expect([...hoursRead(said)!], said).toEqual([time]);
    for (const said of ['às 9h e às 21h', 'at 9am and 9pm', '9h ou 10h', '9h, 10h em vez de 8h', 'every day from 9am to 5pm', 'das 9h às 17h', 'às 12 da manhã']) expect([...hoursRead(said)!], said).toEqual([]);
    expect(hoursRead('muda o valor')).toBeNull(); expect([...hoursRead('a 9')!]).toEqual(['09:00']);
  });
});
