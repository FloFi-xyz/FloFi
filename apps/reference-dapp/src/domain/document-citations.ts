// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AGENTIC-RAG-001 (P05): what a reply may say it took from a document. A model marks a statement with the id of the passage it read ("… 0.95 [d1a2b3c4d5e]"). Here each mark is checked against the passages of the turn, and
 * the person reads a number and, under the reply, FloFi's own line of the document with its section, its publisher, its link and its dates. A model never writes a source: one it made up has nothing to stand on and is taken out.
 *
 *   a mark of no passage of this turn        is removed
 *   a percentage the marked passage lacks    takes the mark away, unless a live reading of the turn gave it. That the person said it, or an earlier reply did, is no reason: the document would seem to confirm it
 *   words in quotation marks                 stay quoted only when a passage marked in the same line holds them, letter for letter but for case and spaces; otherwise the marks go and the words are the model's own
 *   a list of sources the model wrote        is removed
 *
 * This proves that the passage exists, is the one it is said to be and holds the figures and the quotes. Whether it supports the conclusion is a judgement: the evaluation asks for it apart (`evaluation/research-run.test-harness.ts`).
 *
 * The text is a model's, and a document or a person may have dictated it: every pattern here takes a time in proportion to its length, for it runs on each update of a streamed reply. Pure: no I/O.
 */
import { withoutInventedAddresses, withoutLinks } from './copilot-agent';
import { figureGrounded, percentagesIn, statesYearlyAmount, type GroundFigure } from './copilot-visuals';
import { documentPage } from './knowledge-links';

/** A passage a tool returned in this turn, as FloFi stored it. Public text. */
export type DocumentPassage = { readonly id: string; readonly documentId: string; readonly version: number; readonly title: string; readonly section: string; readonly text: string; readonly publisher: string; readonly official: boolean; readonly url: string | null;
  readonly publishedAt: string | null; readonly checkedAt: string; readonly supersededAt: string | null };
export type Passages = ReadonlyMap<string, DocumentPassage>;

// ── Marks ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** One form for all of them once they were read: `[id]` or `[id, id]`. */
const MARK = /\[d[0-9a-f]{10}(?:, d[0-9a-f]{10})*\]/g, MARKS_AT_END = /(?:[ \t]?\[d[0-9a-f]{10}(?:, d[0-9a-f]{10})*\]){1,20}$/, ID = /d[0-9a-f]{10}/g;
/** A short group in brackets with none inside it, or an id by itself. */
const GROUP = /[[(][^[\]()\n]{1,200}[\])]|(?<!\w)d[0-9a-f]{10}(?!\w)/gi, LOOKS_LIKE_ID = /^d[0-9a-f]{5,16}$/i, WHOLE_ID = /^d[0-9a-f]{10}$/i, BETWEEN = /^(?:and|e|refs?|&)$/i;
const idsIn = (text: string) => [...text.matchAll(MARK)].flatMap(mark => mark[0].match(ID)!);
const written = (ids: readonly string[]) => ids.length ? `[${[...new Set(ids)].join(', ')}]` : '';
/** The marks of a text as a model may write them ("[d1; d2]", "(d1)", "[ref d1 and d2]", "d1"), in the one form, without the ones of no passage. */
function readMarks(text: string, passages: Passages): string {
  const known = (id: string) => passages.has(id.toLowerCase()) ? [id.toLowerCase()] : [];
  return text.replace(GROUP, group => {
    if (WHOLE_ID.test(group)) return written(known(group)) || group;
    const words = group.slice(1, -1).split(/[\s,;]+/).filter(Boolean), ids = words.filter(word => LOOKS_LIKE_ID.test(word)), round = group.startsWith('(');
    if (ids.length && words.every(word => LOOKS_LIKE_ID.test(word) || BETWEEN.test(word)) && (!round || ids.every(id => WHOLE_ID.test(id)))) return written(ids.flatMap(known)) || '\ue000';
    return group.replace(/(?<!\w)d[0-9a-f]{10}(?!\w)/gi, id => written(known(id)) || id);
  }).replace(/[ \t]{0,4}\ue000/g, '');
}
/** Without a mark that is still being written at the end of a streamed or cut text. */
function withoutHalfMark(text: string): string {
  const at = Math.max(text.lastIndexOf('['), text.lastIndexOf('(')), tail = at < 0 ? '' : text.slice(at + 1).replace(/…$/, '');
  if (at < 0 || tail.length > 200 || /[\])]/.test(tail)) return text;
  const words = tail.split(/[\s,;]+/).filter(Boolean), half = text[at] === '[' ? words.every(word => /^d[0-9a-f]{0,16}$/i.test(word) || BETWEEN.test(word)) : words.length > 0 && words.every(word => /^d[0-9a-f]{3,16}$/i.test(word));
  return half ? text.slice(0, at).trimEnd() : text;
}

// ── Sentences ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** Where a sentence ends: its stop, what closes with it, and the marks after it, unless the text goes on in small letters: those begin the next one. */
const STOP = /[.!?…]["”»’)*_]{0,3}(?:(?:[ \t]?\[d[0-9a-f]{10}(?:, d[0-9a-f]{10})*\]){1,20}(?=$|[ \t]+[^\p{Ll}\s])|(?=$|[ \t]))/gu;
function sentencesOf(line: string): string[] {
  const out: string[] = []; let from = 0;
  for (const stop of line.matchAll(STOP)) { const end = stop.index + stop[0].length; if (end > from) { out.push(line.slice(from, end)); from = end; } }
  if (from < line.length) out.push(line.slice(from));
  return out;
}
/** Code and FloFi's drawn blocks apart from the words, each line of the words with its line breaks. */
const parts = (text: string) => text.split(/(```[\s\S]*?(?:```|$))/), byLine = (text: string, each: (line: string) => string) => text.split(/(\n+)/).map((line, at) => at % 2 || !line ? line : each(line)).join('');
/** A drawn block counts as one sentence. */
const bySentence = (text: string, each: (sentence: string) => string) => parts(text).map((part, at) => at % 2 ? each(part) : byLine(part, line => sentencesOf(line).map(each).join(''))).join('');
/** "Up to 50%. [id]" reads "Up to 50% [id]." The number of a list item is no sentence, and a quote keeps its own stop. */
function markBeforeStop(sentence: string): string {
  const marks = MARKS_AT_END.exec(sentence)?.[0], words = marks ? sentence.slice(0, -marks.length) : '', stop = words.at(-1) ?? '';
  return marks && /[.!?…]/.test(stop) && !/^\s*\d{1,3}\.$/.test(words) ? `${words.slice(0, -1)} ${marks.trim()}${stop}` : sentence;
}

// ── What a passage holds ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const flat = (text: string) => text.toLowerCase().replace(/[‘’]/g, '\'').replace(/\s+/g, ' ').trim();
const QUOTED = /"([^"\n]{12,600})"|“([^“”\n]{12,600})”|«([^«»\n]{12,600})»|‘([^‘’\n]{12,600})’/g;
/** "1/6" of a document, said as a percentage. */
const fractionsIn = (text: string): GroundFigure[] => [...text.matchAll(/(?<![\d./])(\d{1,3})\/(\d{1,4})(?![\d/])/g)].flatMap(([, over, under]) => Number(under) > 0 && Number(over) < Number(under) ? [{ percent: Number(over) / Number(under) * 100 }] : []);
const grounded = (sentence: string, cited: readonly DocumentPassage[], live: readonly GroundFigure[]) => { const said = percentagesIn(sentence); if (!said.length) return true; const read: GroundFigure[] = [...live, ...cited.flatMap(({ text }) => [...percentagesIn(text), ...fractionsIn(text)])]; return said.every(item => figureGrounded(item.percent, read, true)); };
const citedIn = (text: string, passages: Passages) => [...new Set(idsIn(text))].flatMap(id => passages.get(id) ?? []);

/** The model's words with only the marks that hold, still as ids: what the turn keeps and hands back to the model. `live`: the figures a live reading of this turn gave. */
export function checkedMarks(raw: string, passages: Passages, live: readonly GroundFigure[]): string {
  if (!passages.size) return raw;
  const held = (text: string) => { const cited = citedIn(text, passages); return cited.length && !grounded(text, cited, live) ? text.replace(/[ \t]?\[d[0-9a-f]{10}(?:, d[0-9a-f]{10})*\]/g, '') : text; };
  return parts(readMarks(withoutHalfMark(raw), passages)).map((part, at) => at % 2 ? held(part) : byLine(part, line => {
    const cited = citedIn(line, passages).map(({ text }) => flat(text));
    const said = cited.length ? line.replace(QUOTED, (whole, ...groups: (string | undefined)[]) => { const words = groups.slice(0, 4).find(Boolean)!; return words.split(/\s+/).length < 4 || cited.some(text => text.includes(flat(words).replace(/[.,;:!?…]$/, ''))) ? whole : words; }) : line;
    return sentencesOf(said).map(sentence => markBeforeStop(held(sentence))).join('');
  })).join('');
}
/** A rate as it is now, or what somebody earns. A document can explain one and never says what it is today. */
const OF_NOW = /(?<![\p{L}])(?:APYs?|APRs?|interest|yields?|juros|rendimentos?|rende(?:m|ndo|u)?|deposits?|deposited|depósitos?|suppl(?:y|ied|ying|iers?)|now|today|currently|current|agora|hoje|atual(?:mente)?)(?![\p{L}])/iu, EARNS = /(?<![\p{L}])(?:pay(?:s|ing)?|paid|earn(?:s|ing|ed)?|returns?|paga(?:m|ndo|r)?|ganha(?:m|ndo|r)?)(?![\p{L}])/iu;
/** What a percentage of a rule is of: a fee, a trade, a liquidation. */
const OF_A_RULE = /(?<![\p{L}])(?:fees?|swaps?|trades?|traders?|liquidat\p{L}+|bonus|penalt\p{L}+|bônus|liquida\p{L}+|penalidade|trocas?|negocia\p{L}+|tarifas?|comiss\p{L}+)(?![\p{L}])/iu;
/** Whether a sentence states the figure of a rule that a document it is marked with holds: such a figure needs no live reading behind it. A rate of now, an earning and an amount worked out of one do. */
export function documented(sentence: string, passages: Passages): boolean {
  if (!passages.size) return false;
  const cited = citedIn(sentence, passages);
  return cited.length > 0 && percentagesIn(sentence).length > 0 && !OF_NOW.test(sentence) && (!EARNS.test(sentence) || OF_A_RULE.test(sentence)) && !statesYearlyAmount(sentence) && grounded(sentence, cited, []);
}
/** In a turn that read documents beside live rates: each sentence FloFi can stand behind, by a document or by what was read (`read`), and none of the others. What rests on the readings has to hold as a whole too, for a claim may be spread over two sentences. */
export function onlyFounded(text: string, passages: Passages, read: (words: string) => boolean): string {
  const keep = (rest: boolean) => bySentence(text, sentence => documented(sentence, passages) || rest && read(sentence) ? sentence : '').replace(/\n{3,}/g, '\n\n').trim();
  return read(bySentence(keep(true), sentence => documented(sentence, passages) ? '' : sentence)) ? keep(true) : keep(false);
}

// ── What the person reads ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────
export type CitedDocument = { readonly number: number; readonly passages: readonly DocumentPassage[] };
const HEADING = /^[ \t]*(?:#{1,6}[ \t]+)?[*_]{0,2}(?:Sources|References|Fontes|Referências)[*_]{0,2}:?[*_]{0,2}[ \t]*$/i, LISTED = /^[ \t]*(?:[-*•]|\d{1,2}[.)]|\[)/;
/** Without a list of sources the model wrote at the end. FloFi writes the only one there is. */
export function withoutOwnSources(text: string): string {
  const lines = text.split('\n'), at = lines.findLastIndex(line => HEADING.test(line));
  return at < 0 || !lines.slice(at + 1).every(line => !line.trim() || LISTED.test(line)) ? text : lines.slice(0, at).join('\n').trimEnd();
}
/** The text a person reads: numbers in the place of the ids, one for each document in the order they come, and the documents they are. A number the model wrote itself is not one of them. */
export function numberedSources(text: string, passages: Passages): { readonly text: string; readonly documents: readonly CitedDocument[] } {
  if (!passages.size) return { text, documents: [] };
  const found = new Map<string, DocumentPassage[]>(), order = (item: DocumentPassage) => { const key = `${item.documentId}@${item.version}`, held = found.get(key) ?? []; if (!held.some(({ id }) => id === item.id)) held.push(item); found.set(key, held); return [...found.keys()].indexOf(key) + 1; };
  const shown = parts(text).map((part, at) => (at % 2 ? part : part.replace(/[ \t]?\[\d{1,2}\]/g, '')).replace(MARK, mark => [...new Set(mark.match(ID)!.flatMap(id => { const item = passages.get(id); return item ? [order(item)] : []; }))].map(number => `[${number}]`).join(''))).join('');
  return { text: shown.replace(/(\[\d{1,2}\])(?:[ \t]?\1)+/g, '$1'), documents: [...found.values()].map((items, index) => ({ number: index + 1, passages: items })) };
}
const day = (at: string) => at.slice(0, 10);
/** A name a document gives itself, inside FloFi's own line: short, plain, and with no address or link to follow. */
function named(text: string, max: number): string { const plain = withoutInventedAddresses(withoutLinks(text.slice(0, 600)), []).replace(/[[\]()*_`~<>|\\\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim(); return plain.length > max ? `${plain.slice(0, max - 1).trimEnd()}…` : plain; }
export const SOURCE_NAME = Object.freeze({ title: 80, section: 60, publisher: 40 });
/** FloFi's own lines under a reply that cites documents. On the web the title opens the page; in a chat the address stands beside it, or nowhere when there is no room (`BRIEF`). */
export function sourceList(documents: readonly CitedDocument[], language: 'EN' | 'PT', place: 'WEB' | 'CHAT' | 'BRIEF'): readonly string[] {
  if (!documents.length) return [];
  const pt = language === 'PT', web = place === 'WEB';
  return [pt ? 'Fontes:' : 'Sources:', ...documents.map(({ number, passages: [first, ...more] }) => {
    const { title, url, publisher, official, checkedAt, publishedAt, supersededAt } = first!, sections = [...new Set([first!, ...more].map(item => named(item.section.split(' > ').at(-1)!, SOURCE_NAME.section)).filter(Boolean))].slice(0, web ? 2 : 1), link = url && documentPage(url) ? url : null, name = named(title, SOURCE_NAME.title);
    const from = official ? named(publisher, SOURCE_NAME.publisher) : link ? pt ? 'nota da FloFi sobre a fonte oficial' : 'FloFi\'s note on the official source' : pt ? 'explicação da FloFi' : 'FloFi\'s explanation';
    const dates = supersededAt ? pt ? `versão anterior, substituída até ${day(supersededAt)}` : `earlier version, replaced by ${day(supersededAt)}` : `${publishedAt && official ? `${pt ? 'atualizado em' : 'updated'} ${day(publishedAt)}, ` : ''}${pt ? 'conferido em' : 'checked'} ${day(official ? checkedAt : publishedAt ?? checkedAt)}`;
    return `${web ? `${number}.` : `[${number}]`} ${web && link ? `[${name}](${link})` : name}${sections.length ? ` (${sections.join('; ')})` : ''}, ${from}, ${dates}${place === 'CHAT' && link ? `: ${link}` : ''}`;
  })];
}
/** A line of that list in a chat, apart: its words and the address FloFi wrote after them. Null for any other line. */
export function sourceLineOf(line: string): { readonly words: string; readonly url: string } | null { const found = /^(\[\d{1,2}\] .{1,400}): (https:\/\/\S{1,400})$/.exec(line); return found && documentPage(found[2]!) ? { words: found[1]!, url: found[2]! } : null; }
