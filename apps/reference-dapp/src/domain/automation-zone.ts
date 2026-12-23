// SPDX-License-Identifier: AGPL-3.0-only
/** The hours of an automation as people write them, and the clock they are on. "09:00" is never converted: only the clock it is on changes. Pure. */
import type { AutomationInput } from '../automations/definition.ts';
import { nodesOf } from '../automations/expression.ts';
import type { Language } from '../i18n/language.ts';
import { translate } from '../i18n/translate.ts';
import { clocksNamed, foldText, type ClockNamed } from './condition-words.ts';

/** The time zones every automation card offers by name. Another zone (the device's own, one the person wrote) stays offered beside them as it is. */
export const CARD_TIME_ZONES: readonly { readonly value: string; readonly label: string }[] = Object.freeze([
  { value: 'America/Sao_Paulo', label: 'Brazil' }, { value: 'Europe/Lisbon', label: 'Lisbon' }, { value: 'UTC', label: 'UTC' }]);
export const timeZoneOf = (input: AutomationInput): string => 'schedule' in input ? input.schedule.timezone : input.timezone;
/** The same automation, its hours on another clock. */
export const inTimeZone = (input: AutomationInput, timezone: string): AutomationInput => 'schedule' in input ? { ...input, schedule: { ...input.schedule, timezone } } : { ...input, timezone };
/** Whether it says an hour or a day at all: an alert on a price alone is the same in every zone. */
export const saysHours = (input: AutomationInput): boolean => 'schedule' in input || Boolean('expression' in input && input.expression && nodesOf(input.expression.root).some(node => node.op === 'DURING'));

/**
 * The clock of a person FloFi knows no time zone of: a chat like Telegram gives it to every hour nobody put on another one, and the form that opens reads the hour on the device of whoever opens it
 * (`automation-link.ts`). It is a zone nobody writes, so it is never taken for the UTC they asked for.
 */
export const OWN_CLOCK_ZONE = 'Etc/UTC';
export const onOwnClock = (input: AutomationInput): boolean => timeZoneOf(input) === OWN_CLOCK_ZONE;
/** FloFi's sentence about hours on that clock. */
export const inOwnWords = (text: string, language: Language): string => text.replaceAll(OWN_CLOCK_ZONE, translate(language, 'your time zone'));

// ── Hours as people write them ─────────────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * One hour of a message. `time`: HH:MM, or null when its words can be two hours ("12 da manhã", "2 at night") or none ("25h"), which is asked and never guessed. `how`: what makes the number an hour: its
 * minutes, an "h", "am" or "pm", a word before it ("às 9", "at 9"; `A` for a lone "a 9", which can also be an amount), the part of the day after it, or a word that is an hour by itself.
 */
export type WrittenClock = { readonly at: number; readonly end: number; readonly time: string | null; readonly how: 'COLON' | 'H' | 'MERIDIEM' | 'AT' | 'A' | 'PART' | 'NAMED' };
const MINUTES: Readonly<Record<string, number>> = { meia: 30, cinco: 5, dez: 10, quinze: 15, vinte: 20, 'vinte e cinco': 25, trinta: 30, quarenta: 40, 'quarenta e cinco': 45, cinquenta: 50 };
/** Not an amount of money: "às 9 e 10 USDC", "at 5 dollars". */
const NO_MONEY = String.raw`(?!\s*(?:%|(?:usd[a-z]?|dolar(?:es)?|dollars?|reais|eur[a-z]*|w?eth|sol|w?btc)(?![\p{L}\p{N}])))`, MIN = String.raw`(?:\s*m(?:in(?:uto)?s?)?(?![\p{L}\p{N}]))`;
const AND_MINUTES = String.raw`\s+e\s+(?:(meia|cinco|dez|quinze|vinte\s+e\s+cinco|vinte|trinta|quarenta\s+e\s+cinco|quarenta|cinquenta)(?![\p{L}\p{N}])${NO_MONEY}|([0-5]?\d)(?![\p{N}:]|[.,]\d)(${MIN}|(?![\p{L}])${NO_MONEY}))`;
const PART = String.raw`(manhas?|manhazinha|tard(?:es?|inha)|noit(?:es?|inha)|madrugadas?|mornings?|afternoons?|evenings?|nights?|tonight)(?![\p{L}\p{N}])`;
/** What stands between an hour and its part of the day: "9 da noite", "9h, à noite", "at 9 every night". */
const OF_DAY = String.raw`(?:d[ae]|a|na|pela|in\s+the|at|every|each|tod[ao]s?(?:\s+[ao]s)?)`;
const HOUR = new RegExp(String.raw`(?:(half|quarter)\s+(past|to)\s+)?(?<![\p{L}\p{N}.,:$]|(?:gmt|utc)\s?[-−–+]\s?)(\d{1,2})(?::([0-5]\d)(?:\s*h(?:rs?|s)?(?![\p{L}\p{N}]))?|\s*(h)(?:rs?|s)?(?:([0-5]\d)${MIN}?|\s+([0-5]\d)(?:${MIN}|(?![\p{L}])${NO_MONEY}))?)?(?:\s*([ap])\.?m\.?)?(?![\p{L}\p{N}:%]|[.,]\d)` +
  String.raw`(?:\s+(?:horas?|hours?|hrs?|o'?\s?clock)(?![\p{L}\p{N}]))?(?:${AND_MINUTES}(?:\s+horas?(?![\p{L}\p{N}]))?)?(?:(?:\s+(?:${OF_DAY}\s+)?|\s*[,(–—-]\s*${OF_DAY}\s+)${PART}\)?|\s+(midnight|noon))?(?![\p{L}\p{N}])`, 'gu');
/** "À noite, às 8", "every evening at 9": the part of the day said before the hour. A greeting ("boa noite, às 9h ...") is none. */
const PART_BEFORE = new RegExp(String.raw`(?<![\p{L}\p{N}]|(?:boa|good)\s+)${PART}\s*,?\s*(?:(?:as|at|a)\s+)?$`, 'u');
/** "10 pras 9", "quinze para as 9": minutes before an hour, or a change from one hour to another ("das 10 para as 9"). Asked; "das 9h para as 10h" is the change alone, to its second hour. */
const BEFORE_HOUR = /^\s+(?:pras?|para\s+as?)\s+\d/u, TO_HOUR = /(?:(?<![\p{L}\p{N}])(?:cinco|dez|quinze|vinte(?:\s+e\s+cinco)?)|(?<![\p{N}.,:])\d{1,2})\s+(?:min(?:utos?)?\s+)?(?:pras?|para\s+as?)\s+$/u;
/** "At 10 past 9", "at 20 to 9": minutes as well, where the first number is no hour by itself ("from 9am to 5pm" are two). */
const PAST_HOUR = /^\s+(?:min(?:ute)?s?\s+)?(?:to|past)\s+\d/u;
/** A part of the day said apart from the hour ("às 9h todo dia, à noite"). In the words of a request only: "NIGHT" is a token and "boa noite" a greeting. */
const PART_APART = /(?<![\p{L}\p{N}])(?:(?:a|de|da|na|pela|cada|toda|todas\s+as)\s+(manhas?|manhazinha|tard(?:es?|inha)|noit(?:es?|inha)|madrugadas?)|(?:in\s+the|at|every|each|during\s+the)\s+(mornings?|afternoons?|evenings?|nights?))(?![\p{L}\p{N}])/gu;
const NAMED_HOUR = new RegExp(String.raw`(?<![\p{L}\p{N}])(?:(meio[\s-]dia|noon|midday)|meia[\s-]noite|midnight)(?:${AND_MINUTES})?(?![\p{L}\p{N}])`, 'gu');
/** The hour on the clock of 24 that a part of the day makes of it, or null when nobody says it so. */
function hourOfPart(hour: number, part: string): number | null {
  if (hour > 12 || hour === 0) return hour;
  if (/^(?:manh|morning|madrugada)/.test(part)) return hour < 12 ? hour : part.startsWith('manh') ? null : 0;
  if (/^(?:tard|afternoon)/.test(part)) return hour === 12 ? 12 : hour + 12;
  if (part === 'noon' || part === 'midnight') return hour !== 12 ? null : part === 'noon' ? 12 : 0;
  // "12 da noite" is midnight; "2 at night" is two in the morning to some, and fourteen to nobody.
  return hour === 12 ? part.startsWith('evening') ? null : 0 : hour >= 5 ? hour + 12 : null;
}
const clockText = (minutes: number): string | null => minutes < 0 || minutes >= 24 * 60 ? null : `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
/** The minutes said after "e". Null: a number that can also be another hour ("às 9 e 18"). */
const minutesSaid = (words: string | undefined, digits: string | undefined, unit: string | undefined): number | null => words ? MINUTES[words.replace(/\s+/g, ' ')]! : !digits ? 0 : unit || Number(digits) > 23 ? Number(digits) : null;
/** Every hour a message writes, in its order. */
export function clocksIn(message: string): readonly WrittenClock[] {
  const text = foldText(message), found: WrittenClock[] = [], open = new Map<WrittenClock, number>();
  for (const m of text.matchAll(HOUR)) {
    const [whole, fraction, side, digits, colon, h, joined, spaced, meridiem, words, more, unit, part, named] = m, before = text.slice(0, m.index), rest = text.slice(m.index + whole.length), number = Number(digits);
    const led = new RegExp(`^${NO_MONEY}`, 'u').test(rest) ? /(?<![\p{L}\p{N}])(?:at|as)\s+$/u.test(before) ? 'AT' : /(?<![\p{L}\p{N}])a\s+$/u.test(before) ? 'A' : null : null, said = part ?? named ?? (meridiem ? null : PART_BEFORE.exec(before)?.[1]) ?? null;
    const how = colon !== undefined ? 'COLON' : h ? 'H' : meridiem ? 'MERIDIEM' : part || named || words || more || fraction ? 'PART' : led;
    // "In the last 24h" is how long, never when; "às 24h" is midnight.
    if (!how || number === 24 && led !== 'AT') continue;
    const hour = number === 24 ? 0 : meridiem ? number >= 1 && number <= 12 ? number % 12 + (meridiem === 'p' ? 12 : 0) : null : said ? hourOfPart(number, said) : number <= 23 ? number : null;
    const after = minutesSaid(words, more, unit), written = colon ?? joined ?? spaced, minute = after === null ? null : Number(written ?? 0) + after, moved = fraction ? (fraction === 'half' ? side === 'past' ? 30 : null : side === 'past' ? 15 : -15) : 0;
    const clear = hour !== null && minute !== null && minute <= 59 && moved !== null && !(moved !== 0 && minute > 0) && !(written && after) && !BEFORE_HOUR.test(rest) && !TO_HOUR.test(before) && !(how === led && PAST_HOUR.test(rest));
    const clock: WrittenClock = { at: m.index, end: m.index + whole.length, how, time: clear ? clockText(hour * 60 + minute + moved) : null };
    found.push(clock); if (clear && !said && !meridiem) open.set(clock, number);
  }
  // "Às 9h todo dia, à noite": said apart, the part of the day that would make it another hour is asked about, never left out.
  const apart = [...text.matchAll(PART_APART)].filter(m => !found.some(clock => clock.at < m.index + m[0].length && m.index < clock.end)).map(m => (m[1] ?? m[2])!);
  for (const [clock, number] of open) if (apart.some(part => hourOfPart(number, part) !== number)) found[found.indexOf(clock)] = { ...clock, time: null };
  for (const m of text.matchAll(NAMED_HOUR)) if (!found.some(clock => clock.at < m.index + m[0].length && m.index < clock.end)) {
    const minute = minutesSaid(m[2], m[3], m[4]);
    found.push({ at: m.index, end: m.index + m[0].length, how: 'NAMED', time: minute === null ? null : clockText((m[1] ? 12 * 60 : 0) + minute) });
  }
  return found.sort((a, b) => a.at - b.at);
}
const SUREST: readonly (readonly WrittenClock['how'][])[] = [['COLON'], ['H'], ['MERIDIEM'], ['AT', 'PART'], ['NAMED']];
/** The hours of a message, each with the clock it is said on: the one named after it and before the next hour, or, for the first, before it. */
function hoursOnClocks(message: string): readonly { readonly hour: WrittenClock; readonly on: ClockNamed | null }[] {
  const named = clocksNamed(message).filter(({ refused }) => !refused), hours = clocksIn(message).filter(({ how }) => how !== 'A');
  return hours.map((hour, i) => ({ hour, on: named.find(({ at }) => at >= hour.at && (!hours[i + 1] || at < hours[i + 1]!.at)) ?? (i === 0 ? named.findLast(({ at }) => at < hour.at) : undefined) ?? null }));
}
/** Whether the hours of a message are one moment on several clocks: "12h UTC (9h no meu horário)". */
const sameMoment = (hours: ReturnType<typeof hoursOnClocks>): boolean => hours.length > 1 && hours.every(({ hour, on }) => hour.time !== null && on !== null) && new Set(hours.map(({ on }) => on!.zone)).size === hours.length;
/**
 * The one hour a request is read with, the surest way of writing it first and one that can be read before one that cannot; null when it says none. Two different hours are no one hour, and its time is
 * asked, unless they are the same moment on two clocks: then the first, with its clock (`clockOf`).
 */
export const clockWritten = (message: string): WrittenClock | null => {
  const all = clocksIn(message), ranked = SUREST.flatMap(ways => all.filter(({ how }) => ways.includes(how)));
  const first = ranked.find(({ time }) => time !== null) ?? ranked[0] ?? null;
  if (!first || !ranked.some(({ time }) => time !== null && time !== first.time)) return first;
  const hours = hoursOnClocks(message);
  return sameMoment(hours) ? hours[0]!.hour : { ...first, time: null };
};
/** One hour taking the place of another: "10am instead of 9am", "de 9h para 10h". Right after the first words comes the hour that goes, and after the "to" of a change the one that stays. */
const INSTEAD = /(?<![\p{L}\p{N}])(?:instead\s+of|rather\s+than|em\s+vez\s+d\w+|ao\s+inves\s+d\w+|no\s+lugar\s+d\w+)\s+(?:(?:as|at)\s+)?$/u, FROM = /(?<![\p{L}\p{N}])(?:from|de|das?)\s+$/u;
/** "From 9am to 5pm" is a change only where a word says so, or where the hour there was is known; "das 9h às 17h" never is. */
const PARA = /\s(?:para|pras?)\s+(?:as?\s+)?$/u, TO = /\sto\s+(?:at\s+)?$/u, CHANGING = /(?<![\p{L}\p{N}])(?:chang|mov|switch|shift|reschedul)\w*/u;
/** The hour a message says, when it says one; null when it can be two. Of the two of a change, the new one; and where only `now` tells which that is, the other. */
export function hourSaid(text: string, now: string | null): { readonly time: string | null } | null {
  const clock = clockWritten(text);
  if (!clock || clock.time !== null) return clock && { time: clock.time };
  const folded = foldText(text), hours = clocksIn(text).filter(({ how, time }) => how !== 'A' && time !== null), before = (hour: WrittenClock) => folded.slice(0, hour.at), only = (left: readonly WrittenClock[]) => new Set(left.map(({ time }) => time)).size === 1 ? left[0]!.time : null;
  const gone = hours.filter(hour => INSTEAD.test(before(hour))), last = hours.length > 1 && FROM.test(before(hours[0]!)) ? before(hours.at(-1)!) : '';
  const changed = PARA.test(last) || TO.test(last) && (now !== null || CHANGING.test(folded));
  return { time: gone.length ? only(hours.filter(hour => !gone.includes(hour))) : changed ? now === null ? hours.at(-1)!.time : only(hours.filter(({ time }) => time !== now)) : null };
}
/** The hours a message can be read with: the one it says, or both of one moment on two clocks; none where it says two, or one that can be two. Null: it says no hour. */
export function hoursRead(message: string): ReadonlySet<string> | null {
  const all = clocksIn(message), sure = all.filter(({ how }) => how !== 'A'), times = (of: readonly WrittenClock[]) => new Set(of.flatMap(({ time }) => time ?? []));
  return !all.length ? null : !sure.length ? times(all) : sameMoment(hoursOnClocks(message)) ? times(sure) : new Set([hourSaid(message, null)?.time ?? []].flat());
}
/**
 * The clock the hours of a request are on: the one the latest of its messages that names a clock says, `zone: null` for the person's own. Of two in one message, the one beside `time`. Null: no message
 * names one. 'UNCLEAR': FloFi has no name for it ("GMT-5"), or cannot tell which of two it is.
 */
export function clockOf(messages: readonly string[], time: string | null): { readonly zone: string | null } | 'UNCLEAR' | null {
  for (const message of [...messages].reverse()) {
    const all = clocksNamed(message), named = all.filter(({ refused }) => !refused);
    if (!all.length) continue;
    // "Não em UTC" and nothing else: not that one, so the person's own.
    const said = !named.length ? { zone: null } : new Set(named.map(({ zone }) => zone)).size === 1 ? named[0]! : time === null ? null : hoursOnClocks(message).find(({ hour }) => hour.time === time)?.on ?? null;
    return said && said.zone !== undefined ? { zone: said.zone } : 'UNCLEAR';
  }
  return null;
}
/** A message with every clock it names blanked, in the same places: they name no token and no wallet. */
export const withoutClocks = (text: string): string => blanked(text, clocksNamed(text));
/** The same without its hours. */
export const withoutHours = (text: string): string => blanked(text, clocksIn(text).filter(({ how }) => how !== 'A'));
const blanked = (text: string, spans: readonly { readonly at: number; readonly end: number }[]): string => spans.reduce((left, { at, end }) => left.slice(0, at) + ' '.repeat(end - at) + left.slice(end), text);
