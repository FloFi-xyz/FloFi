// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (C04): the days and hours of a condition, taken together before anything else is read. "On weekdays or on Saturdays", "before 9am or after 6pm" and
 * "not on weekends" are one phrase about time: the "or" and the "not" in them are said of the days, never of the price beside them. Pure.
 */
import type { Word } from './condition-words.ts';

/** One time as it was said: days, hours or both. */
export type TimeItem = { readonly not: boolean; readonly days: readonly number[] | null; readonly hours: { readonly from: string; readonly to: string } | null; /** It is no window as said ("from 1 to 5pm"), so it is asked. */ readonly open: boolean;
  /** "Every Monday", "daily": how often, when it is said of a trade. */ readonly repeats: boolean; /** How it follows the one before it. 'SAME': in one breath ("on weekdays between 9 and 18"). */ readonly join: 'SAME' | 'LIST' | 'ONLY' | 'AND' | 'OR' | 'BUT' | 'MIXED' | null;
  /** The "and" and "or" that join it. */ readonly by: readonly (readonly [number, number])[]; readonly daysAt: readonly [number, number] | null; readonly at: number; readonly end: number };
type Kinds = ReadonlySet<Word['k']>;
const BOUNDARY: Kinds = new Set(['AND', 'OR', 'NOR', 'ANDOR', 'COMMA', 'STOP', 'IF', 'UNLESS', 'THEN', 'ALERT', 'OPEN', 'CLOSE']), RUN: Kinds = new Set(['COMMA', 'STOP', 'AND', 'OR', 'ANDOR', 'ONLY', 'IF', 'PRON', 'EITHER']);
/** What a comparison is made of: with any of these beside it, a time is said of that comparison. */
const COMPARED: Kinds = new Set(['ASSET', 'ADDRESS', 'PROTOCOL', 'METRIC', 'NETWORK', 'MARKET', 'PICK', 'TOKEN', 'SHARE', 'BALANCE', 'POSITION', 'PEG', 'MY', 'BEST', 'DIFF', 'WORTH', 'PRICE', 'CMP', 'MOVE', 'REACH', 'FROM', 'SPAN', 'NUM', 'NOREAD', 'UNREAD', 'ELSEWHERE']);
const NAMED: Kinds = new Set(['ASSET', 'ADDRESS', 'PROTOCOL', 'METRIC']);
const has = (words: readonly Word[], ...kinds: Word['k'][]) => words.some(w => kinds.includes(w.k));
/** The words around one, up to the next "and", comma or "if". */
function clauseAt(words: readonly Word[], at: number): readonly Word[] {
  let from = at, to = at + 1;
  while (from > 0 && !BOUNDARY.has(words[from - 1]!.k)) from--;
  while (to < words.length && !BOUNDARY.has(words[to]!.k)) to++;
  return words.slice(from, to);
}
/** Whether a comparison is already whole: it has its number, or the other thing it is compared with. */
const whole = (words: readonly Word[]) => { const cmp = words.findIndex(w => w.k === 'CMP'); return has(words, 'NUM', 'RANGE', 'PEG', 'ACTION') || cmp !== -1 && words.slice(cmp).some(w => NAMED.has(w.k)); };

/** The words with every phrase about time as one word (`WHEN`). A pair of bare numbers that may be hours or prices ("and between 14 and 18") stays as it is, for the reader to ask. */
export function timed(words: readonly Word[]): Word[] {
  const isTime = (at: number, afterTime = false): boolean => {
    const w = words[at];
    if (!w || w.k !== 'RANGE') return w?.k === 'DAYS' || w?.k === 'HOURS';
    if (w.clock) return true;
    if (!w.hours) return false;
    const clause = clauseAt(words, at);
    if (has(clause, 'DAYS', 'HOURS', 'NUM')) return true;
    if (clause.some(item => COMPARED.has(item.k))) return false;
    let from = at; while (from > 0 && (RUN.has(words[from - 1]!.k) || words[from - 1]!.k === 'NOT')) from--;
    const lead = words.slice(from, at);
    return afterTime || has(lead, 'ONLY') || !has(lead, 'AND', 'OR', 'ANDOR');
  };
  type Making = { -readonly [K in keyof TimeItem]: TimeItem[K] };
  const phrase = (at: number, afterTime: boolean): { items: Making[]; next: number } => {
    const items: Making[] = [], denied = words[at]!.k === 'NOT';
    let i = denied ? at + 1 : at;
    for (; isTime(i, afterTime); i++) {
      const w = words[i]!, last = items.at(-1), blank: Making = { not: false, days: null, hours: null, open: false, repeats: false, join: items.length ? 'SAME' : null, by: [], daysAt: null, at: w.at, end: w.end };
      if (w.k === 'DAYS') {
        if (last && !last.days && !last.not && !w.except) Object.assign(last, { days: w.days, repeats: w.repeats, daysAt: [w.at, w.end], end: w.end });
        else items.push({ ...blank, not: w.except, days: w.days, repeats: w.repeats, daysAt: [w.at, w.end] });
      } else if (w.k === 'HOURS' || w.k === 'RANGE') {
        const outside = w.k === 'RANGE' && w.outside, hours = w.hours, open = hours === null;
        // "On weekdays except Mondays between 9 and 18": the hours are of all of it, not of Monday.
        const target = outside ? undefined : last?.not && items.length > 1 && !items[0]!.hours && !items[0]!.not ? items[0] : last && !last.hours && !last.open ? last : undefined;
        if (target) Object.assign(target, { hours, open: target.open || open, end: Math.max(target.end, w.end) }); else items.push({ ...blank, not: outside, hours, open });
      }
    }
    // "Not" is said of the whole phrase; of one that already leaves something out, nobody can tell.
    if (denied) { if (items.length > 1 || items[0]!.not) for (const item of items) item.open = true; else items[0]!.not = true; items[0]!.at = words[at]!.at; }
    return { items, next: i };
  };
  /** After the time comes nothing of a comparison: "on weekends BTC is below ..." begins the next one. */
  const ends = (at: number, compared: boolean) => { let i = words[at]!.k === 'NOT' ? at + 1 : at; while (isTime(i, true)) i++; const next = words[i]; return !next || next.k === 'HOLD' || BOUNDARY.has(next.k) && !(next.k === 'IF' && compared); };
  const out: Word[] = [];
  for (let i = 0; i < words.length;) {
    const denied = words[i]!.k === 'NOT' && isTime(i + 1);
    if (!denied && !isTime(i)) { out.push(words[i]!); i++; continue; }
    let from = out.length; while (from > 0 && !BOUNDARY.has(out[from - 1]!.k)) from--;
    const said = out.slice(from), unclear = denied && said.some(w => COMPARED.has(w.k)) && !whole(said), compared = out.some(w => COMPARED.has(w.k)), first = phrase(i, false), items = first.items;
    let next = first.next;
    for (;;) {
      let to = next; while (to < words.length && RUN.has(words[to]!.k)) to++;
      const at = words[to]?.k === 'NOT' ? to + 1 : to;
      if (at === next || !isTime(at, true) || !ends(to, compared)) break;
      const run = words.slice(next, to), or = has(run, 'OR'), and = run.some(w => w.k === 'AND' && !w.but), but = run.some(w => w.k === 'AND' && w.but), more = phrase(to, true);
      Object.assign(more.items[0]!, { join: has(run, 'ANDOR') || or && (and || but) ? 'MIXED' : or ? 'OR' : but ? 'BUT' : has(run, 'ONLY') ? 'ONLY' : and ? 'AND' : 'LIST', by: run.filter(w => w.k === 'AND' || w.k === 'OR').map(w => [w.at, w.end] as const) });
      items.push(...more.items); next = more.next;
    }
    out.push({ k: 'WHEN', items, unclear, at: words[i]!.at, end: Math.max(...items.map(item => item.end)) }); i = next;
  }
  return out;
}
