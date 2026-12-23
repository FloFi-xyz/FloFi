// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (C04): the words of a condition as a person writes them, in English and Portuguese, read one after the other into typed words
 * (`condition-authoring.ts` puts them together). Pure: no network, no model.
 *
 * Every word of a message gets a type. A word this file does not know is UNREAD, and one that names a source FloFi has no reading of ("volume", "gas") is NOREAD: both are
 * said to the person, because a word that is skipped quietly is how "does not rise above" once became "rises above". Only words that change nothing are fillers.
 *
 * A number is read by the language of the sentence: "3,000" is three thousand in English and "3.000" is in Portuguese; the other way round it has two readings, and is asked.
 */
import type { Comparison, Metric } from '../automations/expression.ts';
import type { Language } from '../i18n/language.ts';
import type { TimeItem } from './condition-times.ts';
import { detectLanguage } from './conversation-language.ts';
import { amountReadings } from './written-number.ts';

export type Unit = 'USD' | 'PERCENT' | 'POINTS' | 'ASSET' | 'OTHER' | null;
/** A number as written. `value`: null when it has more than one reading (`readings`). `symbol`: the asset or the other currency it counts. */
export type Quantity = { readonly value: string | null; readonly readings: readonly string[]; readonly unit: Unit; readonly symbol: string | null };
/** The words that carry nothing besides what they are. */
type Plain = { readonly [K in 'NOT' | 'UNLESS' | 'IF' | 'ANDOR' | 'NOR' | 'NEITHER' | 'EITHER' | 'BOTH' | 'ONLY' | 'COMMA' | 'STOP' | 'OPEN' | 'CLOSE' | 'REACH' | 'STAY' | 'DIFF' | 'EITHERWAY' | 'BEST'
    | 'CURRENT' | 'FROM' | 'MY' | 'SHARE' | 'PRON' | 'POSITION' | 'BALANCE' | 'WORTH' | 'PRICE' | 'PEG' | 'THEN' | /** "Max 200 USDC a week": a limit of an automation over time, set on its page. */ 'CAP' | 'NOREAD' | /** "Today": an end FloFi's alerts do not have. */ 'TODAY' | /** A network FloFi's conditions do not reach. */ 'ELSEWHERE' | 'UNREAD' | 'FILLER']: { readonly k: K } };
type Kind =
  /** `sign`: "&&" or "||", as FloFi writes them when a person chooses. `but`: sets what follows apart from what came before ("but", "while"). */
  | { readonly k: 'AND'; readonly sign?: true; readonly but?: true } | { readonly k: 'OR'; readonly sign?: true }
  /** `weak`: "tell me", "watch", "I want to know": an alert only beside a condition of its own, otherwise a question or a report. */
  | { readonly k: 'ALERT'; readonly weak?: true }
  /** `percent`: the limit as written. */
  | { readonly k: 'SLIPPAGE'; readonly percent: string }
  | { readonly k: 'NUM'; readonly n: Quantity }
  /** "between A and B"; `hours`: the same two as times of day, when they can be; `clock`: written as times. */
  | { readonly k: 'RANGE'; readonly a: Quantity; readonly b: Quantity; readonly outside: boolean; readonly hours: Hours | null; readonly clock: boolean }
  | { readonly k: 'HOURS'; readonly hours: Hours } | { readonly k: 'DAYS'; readonly days: readonly number[]; readonly except: boolean; readonly repeats: boolean }
  | { readonly k: 'HOLD'; readonly minutes: number | null } | { readonly k: 'SPAN'; readonly minutes: number | null } | { readonly k: 'EVERY'; readonly minutes: number | null }
  /** `size`: said of an amount ("more than", "at least"), not of a level ("above"); after "falls" it is how much, not where to. */
  | { readonly k: 'CMP'; readonly comparison: Comparison; readonly size: boolean }
  | { readonly k: 'MOVE'; readonly down: boolean; readonly to: boolean }
  | { readonly k: 'METRIC'; readonly metric: Metric; /** "Base APY": the network and the metric, or the APY without rewards. */ readonly base?: true }
  | { readonly k: 'ASSET'; readonly symbol: string; /** The network of the same name, when the word says it is one ("on Solana"). */ readonly network: string | null; readonly placed: boolean }
  | { readonly k: 'ADDRESS'; readonly address: string } | { readonly k: 'NETWORK'; readonly network: string } | { readonly k: 'PROTOCOL'; readonly name: string; readonly token: string | null }
  | { readonly k: 'MARKET'; readonly id: string } | { readonly k: 'PICK'; readonly index: number; /** Which position, in place of a number: its own mark (`positionMark`). */ readonly mark?: string } | { readonly k: 'TOKEN'; readonly address: string } | { readonly k: 'ZONE'; /** Null: the person's own clock ("no meu horário"). */ readonly zone: string | null }
  | { readonly k: 'ACTION'; readonly trade: 'BUY' | 'SELL' | 'SWAP' | 'OTHER' | 'PREPARE' }
  | Plain[keyof Plain];
export type Hours = { readonly from: string; readonly to: string };
type Place = { /** Where it is in the message. */ readonly at: number; readonly end: number };
export type Word = (Kind | { /** The days and hours of one phrase, with their own "not", "and" and "or" (`condition-times.ts`). `unclear`: a "not" beside it may be about the comparison. */ readonly k: 'WHEN'; readonly items: readonly TimeItem[]; readonly unclear: boolean }) & Place;

/** The same text without accents, case or typographic quotes, character for character: an offset in it is an offset in the message. */
export function foldText(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const plain = text[i]!.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    out += plain.length === 1 ? plain.replace(/[’‘`´]/, "'") : text[i]!;
  }
  return out;
}
const PT = /(?<![\p{L}\p{N}])(?:se|quando|caso|abaixo|acima|ou|nao|avis[ea]|para|preco|cair|subir|ficar|maior|menor|mais|menos|entre|horas|minutos|dias|uteis|mil|meu|minha|tira|troca|muda|adiciona)(?![\p{L}\p{N}])/gu;
const EN = /(?<![\p{L}\p{N}])(?:if|when|below|above|and|or|not|notify|alert|tell|warn|ping|message|send|remind|price|falls?|drops?|rises?|than|between|hours?|minutes?|days|weekdays|the|is|my|for|make|remove|add|change)(?![\p{L}\p{N}])/gu;
/** The language a condition is written in: its own words first, then the chat's reading, then the conversation's. */
export function conditionLanguage(text: string, fallback: Language): Language {
  const folded = foldText(text), pt = folded.match(PT)?.length ?? 0, en = folded.match(EN)?.length ?? 0;
  return pt > en ? 'PT' : en > pt ? 'EN' : detectLanguage(text) ?? fallback;
}

// ── Numbers ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const START = String.raw`(?<![\p{L}\p{N}])`, END = String.raw`(?![\p{L}\p{N}])`;
const sticky = (source: string) => new RegExp(source, 'uy');
/** "No meu horário", "my time zone", "hora local": the clock of the person's own device. Read on folded text. */
const OWN = String.raw`(?:(?:in|on|no|na|em)\s+)?(?:(?:meu|minha|nosso|nossa|my|our|local)\s+(?:fuso(?:\s+horario)?|horario|hora|time\s?zone|time)|(?:horario|hora|fuso(?:\s+horario)?|time)\s+local)`;
/**
 * A clock a message names, and where. `zone`: a time zone; null for the person's own ("no meu horário"), and undefined for one FloFi has no name for ("GMT-5"). `refused`: the one they do not want ("não em
 * UTC", "em vez de UTC"), which only a "not" right before it says: "sem falta às 9h UTC" asks for UTC.
 */
export type ClockNamed = { readonly at: number; readonly end: number; readonly zone: string | null | undefined; readonly refused: boolean };
const REFUSES = /(?<![\p{L}\p{N}])(?:nao|not|sem|without|instead\s+of|rather\s+than|em\s+vez\s+d[eoa]|ao\s+inves\s+d[eoa]|no\s+lugar\s+d[eoa])\s+(?:(?:e|is|quero|want|usar?|use|in|on|em|no|na|at|the|o|a|com|with|pelo)\s+){0,3}$/u;
/** Every clock a message names, in its order. */
export function clocksNamed(text: string): readonly ClockNamed[] {
  const said = foldText(text), found: ClockNamed[] = [];
  const add = (at: number, end: number, zone: string | null | undefined) => { if (!found.some(item => at < item.end && item.at < end)) found.push({ at, end, zone, refused: false }); };
  const own = new RegExp(`${START}(?:${OWN})${END}`, 'gu'), named = new RegExp(`${START}(?:${ZONE_SAID})${END}`, 'gu'), after = new RegExp(ZONE_AFTER_HOUR, 'gu'), offset = new RegExp(ZONE_OFFSET, 'gu');
  for (const m of said.matchAll(own)) add(m.index, m.index + m[0].length, null);
  for (const m of said.matchAll(named)) add(m.index, m.index + m[0].length, zoneSaidOf(m));
  for (const m of said.matchAll(after)) add(m.index, m.index + m[0].length, zoneOf(m[1]!));
  for (const m of said.matchAll(offset)) add(m.index, m.index + m[0].length, undefined);
  // A refused one starts at its "not".
  return found.map(item => { const no = REFUSES.exec(said.slice(0, item.at)); return no ? { ...item, at: no.index, refused: true } : item; }).sort((a, b) => a.at - b.at);
}
/** A zone in words `clocksNamed` reads back as that same one ("brasilia time"), for a request FloFi writes again; null for a zone it has no words for. */
export function zonePhrase(zone: string): string | null {
  const word = ZONES.find(([id]) => id === zone)?.[1].split('|')[0], said = zone === 'UTC' ? 'UTC' : word ? `${word} time` : null;
  return said !== null && clocksNamed(said)[0]?.zone === zone ? said : null;
}
const NUMBER = sticky(String.raw`(us\$|r\$|\$|€|£|usd\s|eur\s|brl\s)?\s*([-−])?(\d[\d.,]*\d|\d)`);
const SCALE: readonly (readonly [RegExp, number])[] = [[sticky(String.raw`\s?(?:trillions?|trilhao|trilhoes|tri)${END}`), 12], [sticky(String.raw`\s?(?:billions?|bilhao|bilhoes|bn|bi|b)${END}`), 9],
  [sticky(String.raw`(?:\s?(?:millions?|milhao|milhoes|mln|mm|mi)|m)${END}`), 6], [sticky(String.raw`\s?(?:thousands?|mil|k)${END}`), 3]];
const UNITS: readonly (readonly [RegExp, Unit])[] = [[sticky(String.raw`\s*(?:percentage points?|percent points?|points?|p\.?p\.?|pontos? percentuais|ponto percentual|pontos?)(?![\p{L}\p{N}-])`), 'POINTS'],
  [sticky(String.raw`\s*(?:%|(?:percent|per cent|por ?cento|pct)${END})`), 'PERCENT'], [sticky(String.raw`\s*(?:us dollars?|usd|dollars?|dolar(?:es)?|bucks)${END}`), 'USD'],
  [sticky(String.raw`\s*(?:€|£|(?:reais|real|brl|euros?|eur|gbp|pounds?|libras?|yen|gwei|sats?|satoshis?|bps|basis points|minutes?|minutos?|hours?|horas?|days?|dias?|weeks?|semanas?)${END})`), 'OTHER']];
const COUNTED = sticky(String.raw`\s*(eth|weth|btc|wbtc|cbbtc|sol|usdc|usdt|usdg|dai)${END}`);
/** The value moved `digits` places, exactly. */
function shifted(value: string, digits: number): string {
  const [whole = '0', fraction = ''] = value.split('.'), padded = fraction.padEnd(digits, '0'), left = `${whole}${padded.slice(0, digits)}`.replace(/^0+(?=\d)/, ''), rest = padded.slice(digits).replace(/0+$/, '');
  return `${left}${rest ? `.${rest}` : ''}`;
}
type Read<T> = { readonly value: T; readonly end: number };
type Numbered = Quantity & { readonly scaled: boolean };
/** The number written at `at`, with its thousands, millions and unit. */
function numberAt(folded: string, text: string, at: number, language: Language): Read<Numbered> | null {
  NUMBER.lastIndex = at;
  const match = NUMBER.exec(folded);
  if (!match || (match[2] && /[\p{L}\p{N}]/u.test(folded[at - 1] ?? ' '))) return null;
  let end = NUMBER.lastIndex, digits = 0, unit: Unit = null, symbol: string | null = null;
  const prefix = match[1]?.trim(), take = (pattern: RegExp) => { pattern.lastIndex = end; const found = pattern.exec(folded); if (found) end = pattern.lastIndex; return found; };
  if (prefix) { unit = /^(?:us\$|\$|usd)$/.test(prefix) ? 'USD' : 'OTHER'; if (unit === 'OTHER') symbol = prefix.toUpperCase(); }
  let mil = false;
  for (const [pattern, places] of SCALE) { const said = take(pattern); if (said) { digits = places; mil = said[0].trim() === 'mil'; break; } }
  for (const [pattern, kind] of UNITS) {
    const from = end, found = take(pattern);
    if (!found) continue;
    // "$3,000 USD" says one unit twice; "$5%" says two.
    if (unit && unit !== kind) { unit = 'OTHER'; symbol = text.slice(at, end).trim(); } else { unit = kind; if (kind === 'OTHER') symbol = text.slice(from, end).trim(); }
    break;
  }
  const counted = unit ? null : take(COUNTED);
  if (counted) { unit = 'ASSET'; symbol = counted[1]!.toUpperCase(); }
  const written = match[3]!, raw = amountReadings(written), usual = /^[1-9]\d{0,2}(?:,\d{3})+$/.test(written) ? 'EN' : /^[1-9]\d{0,2}(?:\.\d{3})+$/.test(written) ? 'PT' : null;
  // Grouped as the sentence's own language groups thousands: one reading. Grouped as the other one does ("3.000" in English), it is asked.
  const chosen = raw.length > 1 && usual === language ? raw.filter(reading => !reading.includes('.') && reading.length > 3) : raw;
  // "100 mil" is a hundred thousand in Portuguese, and to most people who write it in English a hundred million.
  const readings = chosen.flatMap(reading => (mil && language === 'EN' ? [3, 6] : [digits]).map(places => `${match[2] ? '-' : ''}${places ? shifted(reading, places) : reading}`));
  return { value: { value: readings.length === 1 ? readings[0]! : null, readings, unit, symbol, scaled: digits > 0 }, end };
}

// ── Times ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const COUNT: Readonly<Record<string, number>> = { a: 1, an: 1, one: 1, um: 1, uma: 1, two: 2, dois: 2, duas: 2, three: 3, tres: 3, four: 4, quatro: 4, five: 5, cinco: 5, six: 6, seis: 6, seven: 7, sete: 7, eight: 8, oito: 8,
  nine: 9, nove: 9, ten: 10, dez: 10, twelve: 12, doze: 12, half: 0.5, 'half an': 0.5, 'half a': 0.5, meia: 0.5, meio: 0.5 };
const N = String.raw`(\d+(?:[.,]\d+)?|half an?|half|${Object.keys(COUNT).filter(word => !/half/.test(word)).sort((a, b) => b.length - a.length).join('|')})`;
const U = String.raw`(minutes?|mins?|minutos?|m|hours?|hrs?|horas?|h|days?|dias?|d|weeks?|semanas?)`;
function minutesOf(count: string, unit: string): number | null {
  const n = COUNT[count] ?? Number(count.replace(',', '.')), each = /^m/.test(unit) ? 1 : /^h/.test(unit) ? 60 : /^d/.test(unit) ? 1_440 : 10_080, minutes = n * each;
  return Number.isInteger(minutes) && minutes > 0 ? minutes : null;
}
const T = String.raw`(\d{1,2})(?::([0-5]\d)(?:\s?h(?:rs?|s)?${END})?|h(?:rs?|s)?(?:([0-5]\d)(?:\s?min(?:utos?)?)?)?| ?(?:horas|hours|o'clock)${END})?(?:\s?(am|pm|a\.m\.|p\.m\.)${END})?|(noon|midday|meio[- ]dia)|(midnight|meia[- ]noite)`;
const TIME = sticky(`(?:${T})${END}`);
type Clock = { readonly hour: number; readonly minute: number; readonly half: 'a' | 'p' | null; readonly marked: boolean };
function clockAt(folded: string, at: number): Read<Clock> | null {
  TIME.lastIndex = at;
  const m = TIME.exec(folded);
  if (!m) return null;
  if (m[5]) return { value: { hour: 12, minute: 0, half: null, marked: true }, end: TIME.lastIndex };
  if (m[6]) return { value: { hour: 0, minute: 0, half: null, marked: true }, end: TIME.lastIndex };
  const hour = Number(m[1]), minute = Number(m[2] ?? m[3] ?? 0), half = m[4] ? m[4][0] as 'a' | 'p' : null;
  if (hour > 24 || (hour === 24 && minute) || (half && (hour < 1 || hour > 12))) return null;
  return { value: { hour, minute, half, marked: /[:h']|horas|hours/.test(m[0]) || half !== null }, end: TIME.lastIndex };
}
const clockText = ({ hour, minute, half }: Clock): string => `${String(half ? hour % 12 + (half === 'p' ? 12 : 0) : hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
/** Two times as a window; null when it cannot be told which half of the day one of them is in ("from 1 to 5pm"), or they are the same. */
function hoursOf(a: Clock, b: Clock): Hours | null {
  // "9 to 6pm": nine can only be the morning. "1 to 5pm" may be either.
  if ((a.half === null) !== (b.half === null) && a.hour <= 12 && b.hour <= 12 && !(a.half === null && a.hour % 12 > b.hour % 12)) return null;
  // "Between 9 and 5" is a working day to whoever writes it, and nine at night to five in the morning is not what the clock says either.
  if (a.half === null && b.half === null && a.hour <= 12 && b.hour <= 12 && b.hour > 0 && a.hour > b.hour) return null;
  const from = clockText({ ...a, half: a.half ?? (b.half ? 'a' : null) }).replace('24:00', '00:00'), to = clockText(b), end = to === '00:00' ? '24:00' : to;
  return from === end || (from === '00:00' && end === '24:00') ? null : { from, to: end };
}
const DAY_WORDS = ['monday|mon|segunda(?:-feira)?|seg', 'tuesday|tue|terca(?:-feira)?|ter', 'wednesday|wed|quarta(?:-feira)?|qua', 'thursday|thu|quinta(?:-feira)?|qui', 'friday|fri|sexta(?:-feira)?|sex', 'saturday|sat|sabado|sab', 'sunday|sun|domingo|dom'];
const DAY = `(?:${DAY_WORDS.map(words => `(?:${words})s?`).join('|')})`;
const dayOf = (word: string) => DAY_WORDS.findIndex(words => new RegExp(`^(?:${words})s?$`, 'u').test(word)) + 1;
const ALL_DAYS = [1, 2, 3, 4, 5, 6, 7], WORK_DAYS = [1, 2, 3, 4, 5], WEEKEND = [6, 7];
const daysOf = (phrase: string): readonly number[] => {
  if (/week ?end|fi(?:m|ns|nais|nal) de semana/.test(phrase)) return WEEKEND;
  if (/every ?day|each day|daily|todos os dias|todo (?:o )?dia|diariamente/.test(phrase)) return ALL_DAYS;
  if (/week ?days?|business|working|work days?|uteis|util|dias? de semana/.test(phrase)) return WORK_DAYS;
  const named = [...phrase.matchAll(new RegExp(`${START}${DAY}${END}`, 'gu'))].map(match => dayOf(match[0]));
  if (named.length === 2 && /\s(?:to|through|thru|a|ate)\s|\s?[-–]\s?(?!feira)/.test(phrase.replace(/-feira/g, ''))) {
    const [from, to] = named as [number, number];
    return Array.from({ length: (to - from + 7) % 7 + 1 }, (_, i) => (from - 1 + i) % 7 + 1).sort((a, b) => a - b);
  }
  return [...new Set(named)].sort((a, b) => a - b);
};
const DAY_JOIN = String.raw`(?:\s*(?:,|\/)\s*(?:(?:and|or|e|ou)\s+)?|\s+(?:and|or|e|ou|to|through|thru|a|ate)\s+|\s?[-–]\s?)(?:(?:on|on the|as|aos?|na|no|nas|nos)\s+)?`;
const ON_DAYS = String.raw`(?:(?:on|from|em|aos?|as|nas?|nos?|during|durante)\s+(?:(?:the|os|as|o|a)\s+)?)?`;
const DAYS = String.raw`(?:(?:every|each|toda?s?(?:\s+(?:as|os))?|cada)\s+)?(?:week ?days?|business days?|working days?|work days?|dias? (?:uteis|util|de semana)|week ?ends?|fi(?:m|ns|nais|nal) de semana|every ?day|each day|daily|todos os dias|todo (?:o )?dia|diariamente|${DAY}(?:${DAY_JOIN}${DAY})*)`;

/** Places people name a time zone by. FloFi never guesses one: it is the device's, the person's own word, or UTC, said so. */
const ZONES: readonly (readonly [string, string])[] = [['America/Sao_Paulo', 'brasilia|sao paulo|brazil|brasil|brt'], ['Europe/Lisbon', 'lisbon|lisboa|portugal|wet'], ['Europe/London', 'london|londres'], ['America/New_York', 'new york|nova york|nova iorque|eastern|est|edt'],
  ['America/Los_Angeles', 'los angeles|pacific|pst|pdt'], ['America/Chicago', 'chicago|central'], ['Europe/Paris', 'paris|cet'], ['Europe/Madrid', 'madrid|madri'], ['Europe/Berlin', 'berlin|berlim'], ['Asia/Tokyo', 'tokyo|toquio'],
  ['Asia/Dubai', 'dubai'], ['Asia/Singapore', 'singapore|singapura'], ['UTC', 'utc|gmt']];
const ZONE_WORDS = ZONES.map(([, words]) => words).join('|'), ZONE_CODES = 'brt|est|edt|pst|pdt|cet|wet|utc|gmt';
/**
 * A zone beside a time: a place ("horário de Brasília", "London time") or its code ("BRT"). "GMT-3" is another zone than GMT: it is Brazil's own offset, which no summer time moves. "GMT+0" is UTC. Any
 * other offset (`ZONE_OFFSET`) is of more than one place, and none is chosen.
 */
const ZONE_SAID = String.raw`(?:(?:in|no|em|use|usa|using)\s+)?(?:o\s+)?(?:(?:horario|hora|fuso(?: horario)?|time ?zone|time)\s+(?:de|do|da|of|in)?\s*(${ZONE_WORDS})|(${ZONE_WORDS})\s+(?:time ?zone|time))|\(?(${ZONE_CODES})(?!\s?[+\-−–]\s?\d)\)?` +
  String.raw`|\(?(?:gmt|utc)\s?[-−–]\s?(0?3)(?::?00)?(?![\d:])\)?|\(?(?:gmt|utc)\s?[+\-−–]\s?(00?)(?::?00)?(?![\d:])\)?`;
const ZONE_OFFSET = String.raw`(?<![\p{L}\p{N}])\(?(?:gmt|utc)\s?[+\-−–]\s?\d{1,2}(?::?[0-5]\d)?(?![\d:])\)?`;
const DAY_PART = '(?:manhas?|tardes?|noites?|madrugadas?|mornings?|afternoons?|evenings?|nights?)';
/** Right after an hour, a place alone says its zone ("9h de Brasília", "9am London", "às 9 da noite de Brasília"). */
const ZONE_AFTER_HOUR = String.raw`(?<=\d(?:h|hs|hrs|am|pm|\s?horas)?(?:\s+(?:d[ae]|in the|at)\s+${DAY_PART})?,?\s)(?:(?:de|do|da|no|em|in)\s+)?\(?(${ZONES.filter(([zone]) => zone !== 'UTC').map(([, words]) => words).join('|')})\)?(?![\p{L}\p{N}])`;
const zoneOf = (word: string) => ZONES.find(([, words]) => new RegExp(`^(?:${words})$`, 'u').test(word))?.[0] ?? 'UTC';
/** The zone a match of `ZONE_SAID` says. */
const zoneSaidOf = (m: RegExpMatchArray): string => zoneOf(m[1] ?? m[2] ?? m[3] ?? (m[4] ? 'brt' : 'utc'));

// ── The dictionary ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
type Made = Kind | null;
type Rule = { readonly pattern: RegExp; readonly make: (match: RegExpExecArray) => Made };
const word = (source: string) => sticky(`${START}(?:${source})${END}`);
const said = (source: string, make: Kind | ((match: RegExpExecArray) => Made)): Rule => ({ pattern: word(source), make: typeof make === 'function' ? make : () => make });
const simple = (k: Extract<Kind, { readonly k: string }>['k'], source: string): Rule => said(source, { k } as Kind);
const metric = (name: Metric, source: string): Rule => said(source, { k: 'METRIC', metric: name });
const compares = (comparison: Comparison, size: boolean, source: string): Rule => said(source, { k: 'CMP', comparison, size });
const LATER = String.raw`(?:\s+(?:straight|in a row|consecutive|continuously|seguid[oa]s?|consecutiv[oa]s?|sem parar|direto))?`;
const AT_LEAST = String.raw`(?:(?:at least|more than|over|the last|the past|pelo menos|no minimo|mais de|as ultimas|os ultimos)\s+)?`;
const RATE = 'apys?|yields?|rendimentos?|rentabilidade';
/**
 * In the order they are tried at each place: whole phrases before the words they are made of ("no more than" before "no", "deposit APY" before "deposit").
 */
const RULES: readonly Rule[] = [
  { pattern: sticky(String.raw`\[market:([A-Za-z0-9:_-]{3,120})\]`), make: m => ({ k: 'MARKET', id: m[1]! }) }, { pattern: sticky(String.raw`\[pick:(\d{1,2})\]`), make: m => ({ k: 'PICK', index: Number(m[1]) }) }, { pattern: sticky(String.raw`\[pick:([0-9a-f]{8})\]`), make: m => ({ k: 'PICK', index: 0, mark: m[1]! }) },
  // A clock, in brackets or not: "entre 9h e 18h (UTC)", "(no meu fuso)".
  said(String.raw`\(?(?:${ZONE_SAID})\)?`, m => ({ k: 'ZONE', zone: zoneSaidOf(m) })), said(String.raw`\(?(?:${OWN})\)?`, { k: 'ZONE', zone: null }),
  { pattern: sticky(String.raw`(?:[.!?;:]+|…)(?=\s|$)|\n`), make: m => ({ k: /^[;:]/.test(m[0]) ? 'COMMA' : 'STOP' }) }, { pattern: sticky(','), make: () => ({ k: 'COMMA' }) }, { pattern: sticky(String.raw`[([]`), make: () => ({ k: 'OPEN' }) }, { pattern: sticky(String.raw`[)\]]`), make: () => ({ k: 'CLOSE' }) },
  { pattern: sticky('&&?'), make: m => m[0] === '&&' ? { k: 'AND', sign: true } : { k: 'AND' } }, { pattern: sticky(String.raw`\|\|`), make: () => ({ k: 'OR', sign: true }) },
  { pattern: sticky('<=|≤|=<'), make: () => ({ k: 'CMP', comparison: 'LTE', size: false }) }, { pattern: sticky('>=|≥|=>'), make: () => ({ k: 'CMP', comparison: 'GTE', size: false }) },
  { pattern: sticky('<'), make: () => ({ k: 'CMP', comparison: 'LT', size: false }) }, { pattern: sticky('>'), make: () => ({ k: 'CMP', comparison: 'GT', size: false }) },
  // Time.
  simple('NOREAD', String.raw`(?:for|por|durante)\s+(?:less than|under|up to|at most|menos de|ate|no maximo)\s+${N}\s*${U}`),
  said(String.raw`(?:(?:check(?:ed|ing|s)?|verifi\w+|confer\w+|look(?:ing)?|olh\w+)\s+)?(?:it\s+)?(?:every|each|a cada|cada)\s+(?:${N}\s*)?(minutes?|mins?|minutos?|hours?|hrs?|horas?|h|m)`, m => ({ k: 'EVERY', minutes: minutesOf(m[1] ?? '1', m[2]!) })),
  said('hourly|de hora em hora', { k: 'EVERY', minutes: 60 }),
  said(String.raw`(?:for|por|durante|ha)\s+${AT_LEAST}${N}\s*(?:consecutive\s+|straight\s+)?${U}${LATER}`, m => ({ k: 'HOLD', minutes: minutesOf(m[1]!, m[2]!) })),
  said(String.raw`${N}\s*(?:consecutive\s+|straight\s+)${U}|${N}\s*${U}\s+(?:straight|in a row|seguid[oa]s?|consecutiv[oa]s?|direto)`, m => ({ k: 'HOLD', minutes: minutesOf((m[1] ?? m[3])!, (m[2] ?? m[4])!) })),
  said(String.raw`(?:in|within|over|during|em|nas?|nos?|dentro de)\s+(?:(?:the last|the past|less than|under|ultim[oa]s?|menos de)\s+)?${N}\s*${U}|(?:in|over|during) (?:the last|the past) (day|week)|n[oa] ultim[oa] (dia|semana)`, m => ({ k: 'SPAN', minutes: minutesOf(m[1] ?? '1', (m[2] ?? m[3] ?? m[4])!) })),
  said(String.raw`(?:except|excluding|but not|exceto|menos|fora|mas nao)\s+${ON_DAYS}(${DAYS})`, m => ({ k: 'DAYS', days: daysOf(m[1]!), except: true, repeats: false })),
  said(String.raw`${ON_DAYS}(${DAYS})`, m => ({ k: 'DAYS', days: daysOf(m[1]!), except: false, repeats: /^(?:every|each|tod|cada|daily|diari)/.test(m[1]!) })),
  // One time of day is an instant: FloFi compares at each check, inside a window that has a beginning and an end.
  simple('UNREAD', String.raw`(?:(?:at|as|a)\s+)?\d{1,2}(?::[0-5]\d)?\s?(?:am|pm)|(?:at|as)\s+\d{1,2}(?::[0-5]\d|h(?:[0-5]\d)?|\s+(?:horas|o'clock))`),
  // What is read from the owner's wallet, before the words it is made of.
  simple('SHARE', String.raw`(?:of|in) (?:my|our) (?:total |whole )?(?:portfolio|wallet|assets|holdings|funds|money)|d[aeo]s? (?:minhas?|meus?|nossas?|nossos?) (?:carteira|portfolio|ativos|fundos|patrimonio|dinheiro)|d[ao] (?:carteira|portfolio|patrimonio)`),
  simple('MY', String.raw`(?:in|inside|on) my (?:wallet|portfolio)|n[ao] (?:minha|meu) (?:carteira|portfolio)|(?:that )?i (?:hold|have|own)|(?:que )?eu (?:tenho|tenha|tiver)|que tenho`),
  metric('COLLECTABLE_FEES_USD', String.raw`(?:uncollected|collectable|collectible|unclaimed|pending|accrued|earned) fees|fees (?:to collect|to claim|to be collected|owed|earned|accrued)|taxas (?:a|para) (?:coletar|receber)|taxas (?:acumuladas|nao coletadas|pendentes|coletaveis)`),
  simple('NOREAD', String.raw`(?:(?:go(?:es)?|is|gets?|falls?|sai[ar]?|esta|estiver|ficar|fica)\s+)?(?:out of|outside(?: of)?|in|inside|within|back in|fora d[ae]|dentro d[ae])\s+(?:its |the |my |sua |a )?(?:price )?(?:range|faixa(?: de preco)?)`),
  simple('PEG', String.raw`(?:los(?:es?|ing|t)|break(?:s|ing)?) (?:its |the )?peg|de-?pegs?|(?:away |off )?from (?:its |the )?peg|off (?:its |the )?peg|(?:away |off )from (?:\$1(?![\d.,])|1 dollar|one dollar|the dollar)|perd\w+ (?:a |sua |o )?(?:paridade|peg)|d[ea] (?:sua )?paridade|se (?:afast|desvi)\w+`),
  metric('IDLE_USD', String.raw`(?:value|worth|amount) of (?:my )?idle (?:funds|money|cash|assets)|idle (?:funds|value|money|cash|assets|balance)|(?:funds|value|money) (?:outside|out of|not in) (?:of )?(?:my |any )?positions|(?:valor|dinheiro|fundos|saldo) (?:parad[oa]s?|ocios[oa]s?|sem uso)|(?:valor |dinheiro |fundos )?fora d[ea]s? (?:minhas )?posicoes`),
  metric('DEFI_USD', String.raw`(?:(?:total )?(?:value|amount|money|funds) (?:in|of|on) )?(?:my )?(?:total )?(?:defi|de-fi)(?: positions?| deposits?| value)?|(?:valor |dinheiro |total )?(?:em|n[oa]s?) (?:minhas )?(?:posicoes )?(?:em |de )?defi|(?:minhas )?posicoes (?:em |de )?defi`),
  metric('HEALTH_FACTOR', 'health factors?|hf|fator(?:es)? de saude|health'), metric('LTV', 'ltv|loan[- ]to[- ]value'),
  metric('LIQUIDATION_DISTANCE', String.raw`(?:distance|distancia) (?:to|from|of|ate|para|d[ae]|a) (?:a |o |ser )?(?:liquidation|liquidacao|liquidad[oa])|(?:away )?(?:from|of|to) (?:being )?liquidat(?:ion|ed)|(?:de|da|longe da|longe de) (?:ser )?(?:liquidacao|liquidad[oa])`),
  // Yield markets.
  metric('APY_REWARD', String.raw`(?:rewards?|incentives?) (?:${RATE})|(?:${RATE}) (?:from|of|in) (?:the )?(?:rewards?|incentives?)|(?:${RATE}) d[eao]s? (?:recompensas?|incentivos?)`),
  said(String.raw`(?:${RATE}) (?:without|excluding|before|ex) (?:the )?(?:rewards?|incentives?)|(?:${RATE}) sem (?:as |os |contar as )?(?:recompensas?|incentivos?)|organic apy`, { k: 'METRIC', metric: 'APY_BASE' }),
  said(String.raw`base (?:apy|yield)|apy base`, { k: 'METRIC', metric: 'APY_BASE', base: true }),
  simple('NOREAD', String.raw`borrow(?:ing)? (?:rates?|apys?|costs?|interest)|(?:taxas?|juros|custo|apy) d[eo] emprestimos?`),
  simple('UNREAD', 'exchange rates?|rate of change|taxas? de cambio'),
  metric('APY', String.raw`(?:pay(?:s|ing)?|earn(?:s|ing)?)(?=\s+(?:more|less|above|below|over|under|at least|at most|\d+(?:[.,]\d+)?\s*%))|(?:pag(?:a|ar|am|ando|ue)|rend(?:e|er|em|endo|a))(?=\s+(?:mais|menos|acima|abaixo|pelo menos|no minimo|no maximo|\d+(?:[.,]\d+)?\s*%))|(?:executable |(?:supply|deposit|lending|savings|interest) )?rates?|taxas? (?:executave(?:l|is)|de juros)|(?<=(?:melhor|maior|mais alta) )taxas?|(?:supply|deposit|lending|savings) (?:apys?|yields?)|(?:taxas?|juros|apy) de (?:deposito|rendimento|fornecimento)|annual percentage yield|${RATE}`), metric('TVL', 'tvl|total value locked|valor total (?:bloqueado|travado|depositado)'),
  // What no FloFi source reads. Said by name, never replaced.
  said(String.raw`(?:(?:with|com)\s+)?(?:(?:a|an|uma?|de|of|max|maximum|maxim[oa]|at most|no maximo|up to|ate)\s+)*(?:\d+(?:[.,]\d+)?\s*%\s*(?:max(?:imum)?\s+|de\s+|of\s+)?(?:slippage|derrapagem)|(?:slippage|derrapagem)[^\d%,;.]{0,16}\d+(?:[.,]\d+)?\s*%)`, m => ({ k: 'SLIPPAGE', percent: /\d+(?:[.,]\d+)?/.exec(m[0])![0].replace(',', '.') })),
  simple('NOREAD', String.raw`(?:trading |24h |daily |social )?volumes?(?: de (?:negociacao|trading|negocios))?|(?:taxas? de |preco do )?gas(?: (?:fees?|prices?|costs?))?|(?:network|transaction|bridge) (?:fees?|costs?)|taxas? d[ea] (?:rede|transacao|ponte)|funding(?: rates?)?|open interest|(?:market |social )?sentiment\w*|social(?: (?:media|signals?|mentions?))?|redes sociais|twitter|tweets?|reddit|news|noticias?|` +
    String.raw`rsi|macd|(?:\d+[- ]day )?moving averages?|medias? move(?:l|is)|ema|sma|bollinger|market ?caps?|fdv|valor de mercado|capitalizacao(?: de mercado)?|dominance|dominancia|liquidity|liquidez|holders?|whales?|baleias?|fear and greed|medo e ganancia|trends?|tendencias?|volatil\w+|apr|utili[sz]ation(?: rate)?|utilizacao|` +
    String.raw`impermanent loss|perda impermanente|floor price|nfts?|candles?|velas?|clos(?:es?|ing)(?: price)?|fech(?:a|ar|amento|e)|supports?|resistances?|suporte|resistencia|ath|all[- ]time highs?|maxima historica|pnl|lucros?|prejuizos?|profits?|unlock\w*|(?:in )?real[- ]time|(?:em )?tempo real|(?:only|just) once|once(?=\s*(?:$|[.,;]|(?:if|when)(?![a-z])))|so uma vez|(?:uma )?unica vez|` +
    String.raw`s&p(?: 500)?|nasdaq|inflation|inflacao|dxy|inflows?|outflows?|etfs?|on (?:coinbase|binance|kraken|uniswap price)|na (?:coinbase|binance|kraken)|coinbase|binance|kraken|and then|after that|afterwards|followed by|e depois|em seguida|(?:before|after)(?: (?:the |next )?(?:${DAY}|end|close|open|weekend))?|(?:antes|depois)(?: d[aeo] (?:${DAY}|fim|fechamento|abertura))?|(?:first|primeiro)(?! (?:one|token|coin|result|asset|item|ativo|resultado)\b)`),
  simple('NOREAD', String.raw`by\s+(?:the\s+|next\s+|this\s+)?(?:${DAY}|tomorrow|tonight|noon|midnight|end|close|weekend|week|month|year)(?:\s+of\s+(?:the\s+)?(?:day|week|month|year))?${END}`),
  simple('NOREAD', String.raw`(?:until|till)\s+[\p{L}\p{N}/]+(?:\s+\d+)?|ate (?:o |a |dia |o dia )?(?:amanha|hoje|${DAY}|fim|final|janeiro|fevereiro|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro|\d{1,2}\/\d{1,2})`),
  simple('CAP', String.raw`(?:(?:with|com)\s+)?(?:(?:a|um|uma)\s+)?(?:max(?:imum)?|at most|up to|no more than|limit(?:ed to)?|maximo|no maximo|ate|limite)(?:\s+(?:of|de))?\s+(?:us\$|\$)?\d[\d.,]*\s*(?:usdc|usdt|usdg|devusdc|usd|dollars?|dolares|eth|weth|sol|btc)?\s*(?:\/|per|an?|each|every|por|ao|a cada|cada)\s*(?:day|week|month|dia|semana|mes)`),
  // Logic.
  simple('UNLESS', 'unless|except (?:if|when)|a menos que|a nao ser que|exceto (?:se|quando)|salvo se'), simple('ANDOR', String.raw`and\s?\/\s?or|e\s?\/\s?ou`),
  // "Except between 9 and 18": the "not" of a time (days have theirs above).
  simple('NOT', String.raw`(?:except|excluding|exceto|salvo)(?=\s+(?:(?:for|para|o|the|at|in|on|no|na)\s+)?(?:from|between|before|after|entre|das|de|do|antes|depois|a partir|apos)(?![\p{L}\p{N}]))`), simple('UNREAD', 'not only|nao so|nao apenas'),
  compares('LTE', false, String.raw`at or (?:below|under)|(?:below|under) or at|(?:igual|igual ou) (?:ou )?(?:abaixo|menor)(?: d[eo]| (?:do )?que)?|(?:menor|abaixo) ou igual(?: a)?|less than or equal to`), compares('LTE', true, 'no (?:more|higher|greater) than|at most|no maximo'),
  compares('GTE', false, String.raw`at or (?:above|over)|(?:above|over) or at|(?:igual|igual ou) (?:ou )?(?:acima|maior)(?: d[eo]| (?:do )?que)?|(?:maior|acima) ou igual(?: a)?|greater than or equal to`), compares('GTE', true, 'no (?:less|lower|fewer) than|at least|pelo menos|no minimo'),
  compares('LT', false, String.raw`below|under(?:neath)?|beneath|abaixo(?: d[eoa]s?)?|inferior(?:es)? a[os]?`), compares('LT', true, String.raw`(?:less|lower|smaller|fewer) than|(?:menos|menor(?:es)?) (?:de|(?:do )?que)`),
  compares('GT', false, String.raw`above|over|past|exceed(?:s|ing)?|surpass(?:es|ing)?|tops|acima(?: d[eoa]s?)?|superior(?:es)? a[os]?|(?:passa(?:r|rem|m)?|passe[m]?) (?:d[eoa]s?|[oa]s?)|pass(?:es)?(?=\s+(?:us)?\$?\d)|ultrapass\w+|super(?:a|ar|e|em|arem)|exced\w+`), compares('GT', true, String.raw`(?:more|greater|higher|bigger|larger) than|(?:mais|maior(?:es)?) (?:de|(?:do )?que)`),
  simple('NOT', String.raw`not|never|no longer|cannot|can not|won't|(?:is|are|does|do|did|has|have|was|were|will|would|ca)n'?t|nao|nunca|jamais|deix(?:a|ar|e|ou) de|stop(?:s|ped)?(?: being)?`), simple('NOR', 'nor|(?:e )?nem'), simple('NEITHER', 'neither'),
  simple('IF', String.raw`if and only if|if|when(?:ever)?|once|(?:every|each|any) time|as soon as|in case|provided(?: that)?|se|quando|assim que|caso|sempre que|(?:toda|cada) vez que|desde que|logo que`),
  said('but|mas|porem|while|enquanto', { k: 'AND', but: true }), simple('AND', String.raw`and(?: also| that)?|as well as|e(?: tambem| que)?|plus`), simple('OR', String.raw`or(?: else)?|ou(?: entao)?`), simple('UNREAD', '(?:only|just|exactly) one(?: of)?|(?:apenas|so|somente|exatamente) uma? d(?:[eoa]s?|el[ea]s)|none(?: of(?: them)?)?|nenhuma?(?: d(?:[eoa]s?|el[ea]s))?(?: dois| duas)?'), simple('EITHER', 'at least one of|pelo menos uma? d[eoa]s?|either|any of|one of|qualquer um(?:a)?(?: d[eoa]s?)?'), simple('BOTH', 'both|all of|ambos|ambas|os dois|as duas'), simple('ONLY', 'only|just|so|somente|apenas'),
  simple('FILLER', String.raw`(?:pass(?:a|ar|e|em|arem)|break(?:s|ing)?|romp(?:e|er|a)|sit(?:s|ting)?|mov(?:es?|ing)|mov(?:er|a)|vai|va|ir|for)(?=\s+(?:back\s+|de volta\s+)?(?:above|below|under|over|acima|abaixo))`),
  // Movement.
  said(String.raw`(falls?|falling|fell|drops?|dropp(?:ed|ing)|declines?|go(?:es)? down|dips?|sinks?|slides?|decreases?|crash(?:es)?|loses?|ca[ii]|cair|cairem|caia|caiam|caiu|caindo|desce[rmu]?|descerem|desca|diminu\w+|recu(?:a|ar|e)|perd(?:e|er|a|eu)|desvaloriz\w+|baix(?:a|ar|e))(?:\s+(to|para|ate|a)(?=\s+(?:(?:us)?\$?\d|(?:less|more|below|above|under|over|at|menos|mais|abaixo|acima|no m|pelo m))))?`, m => ({ k: 'MOVE', down: true, to: Boolean(m[2]) })),
  said(String.raw`(rises?|rising|rose|climbs?|go(?:es)? up|increases?|jumps?|gains?|grows?|sobe[m]?|subir|subirem|suba[m]?|subiu|subindo|aument\w+|cresc\w+|valoriz\w+|ganh(?:a|ar|e))(?:\s+(to|para|ate|a)(?=\s+(?:(?:us)?\$?\d|(?:less|more|below|above|under|over|at|menos|mais|abaixo|acima|no m|pelo m))))?`, m => ({ k: 'MOVE', down: false, to: Boolean(m[2]) })),
  simple('REACH', String.raw`reach(?:es)?|hits?|touch(?:es)?|gets? to|cross(?:es)?|ating\w+|cheg(?:a|ar|ue) (?:a|ao|aos|em)|bat(?:e|er|a)(?: em| os| n[ao]s?)?|alcanc\w+|cruz(?:a|ar|e)|equals?|is exactly`), simple('STAY', String.raw`stays?|remains?|keeps?|holds?|permanec\w+|(?:se )?mant\w+|continu\w+`),
  simple('DIFF', String.raw`(?:difference|spread|gap)(?: between)?|(?:diferenca|spread)(?: entre)?`), simple('EITHERWAY', 'in either direction|either way|em qualquer direcao|para qualquer lado'), simple('BEST', String.raw`(?:best|highest|top)(?: executable| available)?|melhor|mais alt[oa]|maior`),
  simple('CURRENT', String.raw`(?:(?:than|from|its|their|the|do|de|o|que|what|a partir d[eo]) )*(?:(?:current|today's) (?:price|value|level)|(?:it is |it's |is )?(?:worth )?(?:right )?now(?: on)?|(?<=from )here|preco atual|valor atual|preco de (?:agora|hoje)|(?:o que )?vale (?:agora|hoje)|agora|(?:it is |it's |is )worth today)|(?:than|do que) (?:today|hoje)`),
  simple('TODAY', 'today|tonight|hoje|(?:esta|essa|nesta) noite'),
  { pattern: sticky(String.raw`${START}(?:from|since|desde|a partir de|measured from|compared (?:to|with)|relative to|em relacao a|de)(?=\s+(?:us\$|\$|usd\s)?\s*\d)`), make: () => ({ k: 'FROM' }) },
  // Who does what.
  simple('ALERT', String.raw`(?:please )?(?:notify|alert|ping|warn|message|remind|inform) (?:me|us)|let me know|give me (?:a|an) (?:alert|notification|heads[- ]up)|send me (?:a|an) (?:alert|notification|message|warning|ping)|(?:create|set(?: up)?|make|build|configure) (?:me )?(?:a|an|another) (?:new )?(?:price |yield |condition )?(?:alert|alarm|notification|trigger|automation|rule)|` +
    String.raw`(?:i(?:'d| would)? (?:want|like|need) )?(?:to be |be )(?:notified|alerted|told|warned)|(?:i want |i need )?an? (?:price )?alert|notify|alert|` +
    String.raw`(?:me |nos )?(?:avis(?:e|a|ar|em)|notifi(?:que|ca|car|quem)|alert(?:e|a|ar|em)|inform(?:e|a|ar)|lembr(?:e|a|ar))(?:-me| me|-nos)?|(?:me )?(?:mand(?:e|a|ar)|envi(?:e|a|ar)|d(?:e|a|ar)) (?:um|uma) (?:alerta|aviso|notificacao|mensagem)|` +
    String.raw`(?:(?:cri(?:e|a|ar)|faz(?:er)?|faca|coloc(?:a|ar|que)|configur(?:e|a|ar)|program(?:e|a|ar)|quero|queria|preciso de|gostaria de) )(?:me )?(?:um|uma|outro) (?:novo |nova )?(?:alerta|aviso|notificacao|automacao|gatilho|regra)(?: de preco)?|(?:quero|queria|gostaria de|preciso) ser (?:avisad[oa]|notificad[oa]|alertad[oa])|(?:um )?(?:alerta|aviso)`),
  said(String.raw`(?:please )?tell (?:me|us)|i(?:'d| would)? (?:want|like|need) to know|monitor|watch|keep an eye on|me (?:diga|diz|fale|fala|conte|conta)|(?:quero|queria|gostaria de|preciso) saber|monitor(?:e|a|ar)|acompanh(?:e|a|ar)`, { k: 'ALERT', weak: true }),
  said(String.raw`(buy(?:ing)?|purchase|compr\w*)|(sell(?:ing)?|vend\w*)|(swap|trade|exchange|convert\w*|troque|trocar)|(prepar\w*)|(supply|deposit|lend|borrow|repay|withdraw|send|transfer|bridge|stake|unstake|depositar?|deposite|emprest\w+|pegar emprestado|envi(?:e|a|ar)|mand(?:e|a|ar)|transfer\w+|transfir\w+|sac(?:a|ar|que)|retir(?:e|a|ar)|pag(?:a|ar|ue))`,
    m => ({ k: 'ACTION', trade: m[1] ? 'BUY' : m[2] ? 'SELL' : m[3] ? 'SWAP' : m[4] ? 'PREPARE' : 'OTHER' })),
];
/** After the numbers: names, and the short words that would otherwise take them apart. */
const NAMES: readonly Rule[] = [
  simple('ELSEWHERE', String.raw`(?:(?:on|na|no|em)\s+)?(?:polygon|optimism|bnb(?: chain)?|bsc|avalanche|avax|fantom|zksync|linea|scroll|blast|mantle|gnosis|celo|sui|aptos|tron|unichain|world ?chain|sonic|berachain|hyperliquid|(?:base |ethereum |arbitrum )?sepolia|devnet|testnet)`),
  said(String.raw`(?:(?:on|in|na|no|em|at|rede|network|via)\s+(?:the\s+)?(?:rede\s+|network\s+)?)(ethereum|solana)(?:\s+(?:mainnet|network|chain))?|(ethereum|solana)\s+(?:mainnet|network|chain)`, m => ({ k: 'NETWORK', network: (m[1] ?? m[2])! })),
  said(String.raw`(?:(?:on|in|na|no|em|at|da|do|rede|network)\s+(?:the\s+)?(base|arbitrum(?: one)?|robinhood(?: chain)?)|(base(?!\s+(?:apy|yield))|arbitrum(?: one)?|robinhood(?: chain)?))(?:\s+(?:mainnet|network|chain))?`, m => { const name = (m[1] ?? m[2])!; return { k: 'NETWORK', network: name.startsWith('arb') ? 'arbitrum-one' : name.startsWith('rob') ? 'robinhood' : 'base' }; }),
  said(String.raw`(aave(?: v3)?)|(kamino(?: lend)?|klend)|(jupiter lend|jlend|jup lend)|(morpho(?: blue)?)|(compound(?: v3| finance)?)|(uniswap(?: v[34])?)|(spark(?: lend)?|fluid|euler|moonwell|maple|pendle|lido|rocket ?pool|ethena|sky|orca|raydium|marginfi|drift|curve|yearn|venus|radiant|silo|seamless|aerodrome|solend|jito|marinade|jupiter)`,
    m => ({ k: 'PROTOCOL', name: m[1] ? 'aave v3' : m[2] ? 'kamino lend' : m[3] ? 'jupiter lend' : m[0], token: m[1] === 'aave' ? 'AAVE' : m[4] ? 'MORPHO' : m[5] ? 'COMP' : m[6] ? 'UNI' : m[7] ? m[7].toUpperCase() : null })),
  said('(eth|ether)|(btc|bitcoins?)|(sol)|(usdc)|(usdt|tether)', m => ({ k: 'ASSET', symbol: m[1] ? 'ETH' : m[2] ? 'BTC' : m[3] ? 'SOL' : m[4] ? 'USDC' : 'USDT', network: null, placed: false })), said('ethereum|solana', m => ({ k: 'ASSET', symbol: m[0] === 'solana' ? 'SOL' : 'ETH', network: m[0], placed: false })),
  metric('NET_USD', String.raw`(?:total )?net (?:worth|value)|(?:valor|patrimonio) liquido(?: total)?|patrimonio(?: total)?|(?:total )?portfolio(?:'s)?(?: (?:total|value|worth))?|carteira(?: total)?|wallet(?:'s)?(?: (?:total|value|worth))?`),
  metric('DEBT_USD', String.raw`(?:total )?debts?|dividas?(?: total)?`), simple('MY', 'my|mine|our|meus?|minhas?|nossos?|nossas?'), simple('PRON', 'its?|they|them|their|el[ea]s?|del[ea]s?'), simple('POSITION', String.raw`(?:(?:liquidity|lending|lp) )?positions?|posic(?:ao|oes)(?: de (?:liquidez|emprestimo))?`),
  simple('BALANCE', 'balances?|saldos?|holdings?'), simple('PRICE', 'prices?|precos?|cotacao|trad(?:es|ing) at'), simple('WORTH', "worth|values?|valor(?:es)?|vale[rmu]?|valendo"), simple('THEN', 'then|entao'),
  simple('FILLER', String.raw`(?<=')s|(?:on|by|via|through|no|pelo|por|in) telegram|telegram|please|pls|por favor|thanks|thank you|obrigad[oa]|hi|hello|hey|ok(?:ay)?|oi|ola|can you|could you|would you|will you|voce pode(?:ria)?|pode(?:ria)?|i'd like|i would like|i want|i need|i|we|you|me|us|eu|mim|voces?|quero|queria|gostaria(?: de)?|preciso|` +
    String.raw`the|an?|of|is|are|am|be(?:en|ing|comes?)?|was|were|ha[sd]|have|do(?:es)?|did|to|for|at|on|in|by|as|than|this|that|these|those|there|any|ever|even|still|also|too|current(?:ly)?|moves?|moving|automatically|immediately|right away|will|would|should|get(?:s|ting)?|go(?:es|ing)?|happens?|occurs?|levels?|marks?|points?|markets?|pools?|vaults?|assets?|tokens?|coins?|crypto|amounts?|time|moment|conditions?|following|true|met|between|away|by|side|new|one|` +
    String.raw`os?|as|uma?|uns|umas|d[eoa]s?|em|n[oa]s?|aos?|pel[oa]s?|por|para|pra|pro|que|est(?:a|ar|arem|ao|iver|iverem|eja|ejam)|fi(?:car|ca|cam|carem|que|quem|cou)|ser|sejam?|sera|for(?:em)?|foi|tiver(?:em)?|ter|tem|tenham?|houver|ai|aqui|ess[ea]s?|isso|est[ea]s?|isto|qualquer|ainda|atual(?:mente)?|tambem|certo|moedas?|cripto(?:moeda)?s?|ativos?|nive(?:l|is)|marca|patamar|pontos?|mercados?|cofres?|quantidade|momento|` +
    String.raw`automaticamente|imediatamente|na hora|condic(?:ao|oes)|seguintes?|verdade(?:ira)?s?|atendidas?|cada|vez|entre|nov[oa]`)];
const ADDRESS = sticky(String.raw`(?<![A-Za-z0-9])(?:0x[0-9a-fA-F]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})(?![A-Za-z0-9])`);
const CAPITALS = sticky(String.raw`${START}([A-Z][A-Z0-9]{1,9})(?=\s+(?:price\s+|token\s+)?(?:is|falls?|drops?|dips?|rises?|climbs?|jumps?|goes|gets|hits?|reach(?:es)?|trades|crosses|below|above|under|over|cai|cair|caia|sobe|subir|suba|estiver|esta|fica|ficar|passar|ating\w+|cheg\w+|abaixo|acima|[<>])(?![A-Za-z]))`);
/** The asset a person picked from FloFi's list, by its exact address (its letters keep their case, so it is read from the message itself). */
const PICKED = sticky(String.raw`\[asset:(0x[0-9a-fA-F]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})\]`);
/** A ticker as people write one: `$bonk`, "WIF", "cbBTC". */
const TICKER = sticky(String.raw`${START}(?:\$([A-Za-z][A-Za-z0-9]{1,19})|((?=[^A-Z\s]*[A-Z][^A-Z\s]*[A-Z])[A-Za-z][A-Za-z0-9.]{1,14}[A-Za-z0-9]|[A-Z]{2}))${END}`);
const ANY = sticky(String.raw`[\p{L}\p{N}][\p{L}\p{N}'.%/+-]*|[^\s\p{L}\p{N}]`);
const OUTSIDE = word(String.raw`(?:leaves?|exits?|sai[ar]?|fora|outside(?: of)?|out of)(?:\s+(?:the|a|da|de|do|of))*\s+(?:range|band|faixa|intervalo)(?=\s+(?:us)?\$?\d)|(?:(?:leaves?|exits?|go(?:es)? outside|sai[ar]?|fora|outside(?: of)?|out of)(?:\s+(?:the|a|da|de|do|of))*(?:\s+(?:range|band|faixa|intervalo))?(?:\s+(?:of|from|de))?\s+)?(?:between|from|entre|das|de)`);
const JOIN = sticky(String.raw`\s+(?:and|to|e|a|as|ate|and the)\s+(?:as\s+)?`);
const SIDE_HOURS = word(String.raw`(after|from|depois d[aeo]s?|a partir d[aeo]s?|apos as?)|(before|until|antes d[aeo]s?|ate as?)`);

/** "between A and B", "from 9 to 18", "das 9 às 18". */
function rangeAt(folded: string, text: string, at: number, language: Language): (Kind & { readonly end: number }) | null {
  OUTSIDE.lastIndex = at;
  const lead = OUTSIDE.exec(folded);
  if (!lead) return null;
  let from = OUTSIDE.lastIndex; while (folded[from] === ' ') from++;
  const outside = /^(?:leave|exit|go|sa[ií]|fora|out)/.test(lead[0]), join = (end: number) => { JOIN.lastIndex = end; return JOIN.exec(folded) ? JOIN.lastIndex : null; };
  const first = clockAt(folded, from), middle = first && join(first.end), second = middle ? clockAt(folded, middle) : null, clock = Boolean(first && second && (first.value.marked || second.value.marked)), hours = first && second ? hoursOf(first.value, second.value) : null;
  if (clock && second) return { k: 'RANGE', a: NONE, b: NONE, outside, hours, clock: true, end: second.end };
  const a = numberAt(folded, text, from, language), after = a && join(a.end), b = after ? numberAt(folded, text, after, language) : null;
  // "from 3000 to 3500" is a movement, not a range; bare hours may still follow the days they belong to.
  if (!a || !b || (/(?:from|das|de)$/.test(lead[0]) && !hours && !outside)) return null;
  // "between 3 and 4k" may mean 3 or 3,000: asked. A unit said once is said of both.
  const unit = a.value.unit ?? b.value.unit, symbol = a.value.symbol ?? b.value.symbol, left = !a.value.scaled && b.value.scaled ? { ...a.value, value: null } : a.value;
  return { k: 'RANGE', a: quantity({ ...left, unit: left.unit ?? unit, symbol: left.symbol ?? symbol }), b: quantity({ ...b.value, unit: b.value.unit ?? unit, symbol: b.value.symbol ?? symbol }), outside, hours: a.value.unit || b.value.unit ? null : hours, clock: false, end: b.end };
}
const quantity = ({ value, readings, unit, symbol }: Quantity): Quantity => ({ value, readings, unit, symbol });
const NONE: Quantity = { value: null, readings: [], unit: null, symbol: null };
/** "after 18h", "antes das 9h": the part of the day on one side of a time. Only a time written as one. */
function sideAt(folded: string, at: number): (Kind & { readonly end: number }) | null {
  SIDE_HOURS.lastIndex = at;
  const lead = SIDE_HOURS.exec(folded);
  if (!lead) return null;
  let from = SIDE_HOURS.lastIndex; while (folded[from] === ' ') from++;
  const time = clockAt(folded, from);
  if (!time?.value.marked) return null;
  const at_ = clockText(time.value);
  return at_ === '00:00' || at_ === '24:00' ? null : { k: 'HOURS', hours: lead[1] ? { from: at_, to: '24:00' } : { from: '00:00', to: at_ }, end: time.end };
}

/** Every word of a message, in order, with its place. Fillers are left out; nothing else is. */
export function wordsOf(text: string, fallback: Language): { readonly words: readonly Word[]; readonly language: Language } {
  const folded = foldText(text), language = conditionLanguage(text, fallback), words: Word[] = [];
  const attempt = (rules: readonly Rule[], at: number): (Kind & { readonly end: number }) | null => {
    for (const { pattern, make } of rules) { pattern.lastIndex = at; const match = pattern.exec(folded), made = match && match[0].length ? make(match) : null; if (made) return { ...made, end: at + match![0].length }; }
    return null;
  };
  for (let at = 0; at < text.length;) {
    if (/[ \t\r"'“”«»*_]/.test(folded[at]!)) { at++; continue; }
    ADDRESS.lastIndex = at; PICKED.lastIndex = at;
    const address = ADDRESS.exec(text), picked = PICKED.exec(text);
    let found: (Kind & { readonly end: number }) | null = picked ? { k: 'TOKEN', address: picked[1]!, end: PICKED.lastIndex } : address ? { k: 'ADDRESS', address: address[0], end: ADDRESS.lastIndex } : null;
    // "No" is "in the" in Portuguese and a negation in English.
    if (!found && language === 'EN' && /^no(?![\p{L}\p{N}])/u.test(folded.slice(at)) && !/[\p{L}\p{N}]/u.test(folded[at - 1] ?? ' ') && !/^no (?:more|less|higher|lower|fewer|greater) than|^no longer/.test(folded.slice(at))) found = { k: 'UNREAD', end: at + 2 };
    // A word in capitals that the dictionary only knows as a common word is still a ticker when it is written as one ("$SPARK").
    TICKER.lastIndex = at;
    const ticker = !found && folded[at] === '$' ? TICKER.exec(text) : null;
    if (ticker) found = { k: 'ASSET', symbol: ticker[1]!, network: null, placed: false, end: TICKER.lastIndex };
    found ??= rangeAt(folded, text, at, language) ?? sideAt(folded, at) ?? attempt(RULES, at);
    if (!found) {
      const number = /[\d$€£−-]|us\$|r\$|usd|eur|brl/.test(folded.slice(at, at + 3)) ? numberAt(folded, text, at, language) : null;
      if (number) found = { k: 'NUM', n: quantity(number.value), end: number.end };
    }
    found ??= attempt(NAMES, at);
    // "MON falls below $0.05", "or ME drops": in capitals, before what a price does, a day or a small word is the name of a token.
    if (found && (found.k === 'FILLER' || found.k === 'DAYS') && /\p{Ll}/u.test(text)) { CAPITALS.lastIndex = at; const named = CAPITALS.exec(text); if (named) found = { k: 'ASSET', symbol: named[1]!, network: null, placed: false, end: at + named[1]!.length }; }
    if (!found) { TICKER.lastIndex = at; const named = TICKER.exec(text); if (named) found = { k: 'ASSET', symbol: (named[1] ?? named[2])!, network: null, placed: false, end: TICKER.lastIndex }; }
    if (!found) { ANY.lastIndex = at; found = { k: 'UNREAD', end: ANY.exec(folded) ? ANY.lastIndex : at + 1 }; }
    if (found.k !== 'FILLER') words.push({ ...found, at } as Word);
    at = Math.max(found.end, at + 1);
  }
  return { words, language };
}
