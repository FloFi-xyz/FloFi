// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AGENTIC-RAG-001 (P02): a published page as text FloFi can quote. `readDocument` takes the markup out of Markdown, MDX or MediaWiki and keeps the words, tables and formulas; `passagesOf` cuts that text along
 * its own sections, paragraphs, list items and sentences. A passage is a slice of the text (`text.slice(start, end)`), so whether it still is what was read can be checked at any time.
 *
 * A page is data from outside: nothing in it is run, rendered or obeyed. Comments and components, which a reader of the page does not see, are left out, and so are characters that do not show.
 * Every pattern takes a time in proportion to the length of the page: the worker that reads it also follows people's transactions. Pure: no I/O.
 */
export type ReadDocument = { readonly title: string; /** What a reader sees, without markup. Headings are lines of their own, marked `#`. */ readonly text: string };
export type Passage = { readonly ordinal: number; /** The headings above it, outermost first. */ readonly section: string; readonly start: number; readonly end: number; readonly text: string };
/** Words of a passage: long enough to hold a rule with its exceptions, short enough that several fit in an answer to the model. */
export const PASSAGE_WORDS = Object.freeze({ target: 130, most: 200, least: 25 });
export const DOCUMENT_LIMITS = Object.freeze({ maxBytes: 512 * 1024, maxPassages: 400, codeLines: 12, /** Characters of a line and of a name, and blocks of a page: no page of the registry is near them. */ line: 20_000, name: 160, blocks: 4_000 });

/** Characters that draw nothing or change the direction of a text: a place to hide words from a person. */
// eslint-disable-next-line no-control-regex
const UNSEEN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff\u{e0000}-\u{e007f}]|[\ufe00-\ufe0f]/gu;
const ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'', nbsp: ' ', mdash: '—', ndash: '–', hellip: '…', times: '×', minus: '−' };
const withoutEntities = (text: string) => text.replace(/&(amp|lt|gt|quot|apos|nbsp|mdash|ndash|hellip|times|minus);/g, (_, name: string) => ENTITIES[name]!);
/** Links as their words, emphasis and code marks as what they mark. Each pattern stops at the first character that cannot be part of it and has a longest length, so a line costs its length and no more. */
const inlineText = (line: string) => withoutEntities(line.replace(/[ \t]+/g, ' ').replace(/!\[[^[\]]{0,500}\]\([^()\s]{0,1000}(?: "[^"]{0,300}")?\)/g, '').replace(/\[([^[\]]{1,500})\]\([^()\s]{0,1000}(?:\([^()\s]{0,300}\)[^()\s]{0,1000}){0,3}(?: "[^"]{0,300}")?\)/g, '$1').replace(/\[([^[\]]{1,500})\]\[[^[\]]{0,100}\]/g, '$1')
  .replace(/\*\*([^*]{1,2000})\*\*|__([^_]{1,2000})__/g, '$1$2').replace(/(^|[\s(])[*_]([^*_\s][^*_]{0,1000})[*_](?=[\s).,;:!?]|$)/g, '$1$2').replace(/`([^`]{1,2000})`/g, '$1').replace(/ ?\{#[\w-]{1,200}\} ?$/, '').replace(/\\([_*#`[\]$|<>{}()-])/g, '$1')
  .replace(/<sup>([^<]{0,200})<\/sup>/gi, (_, up: string) => `^${up.trim()}`).replace(/<sub>([^<]{0,200})<\/sub>/gi, (_, down: string) => `_${down.trim()}`).replace(/<\/?[A-Za-z][^<>]{0,2000}>/g, '')).replace(/ +/g, ' ');
/** `text` with `put` in the place of what stands between two marks. One that never closes is text. */
function between(text: string, open: string, close: string, put: (inner: string) => string = () => ''): string {
  let out = '', from = 0;
  for (let at = text.indexOf(open); at >= 0; at = text.indexOf(open, from)) { const end = text.indexOf(close, at + open.length); if (end < 0) break; out += text.slice(from, at) + put(text.slice(at + open.length, end)); from = end + close.length; }
  return out + text.slice(from);
}
const frontMatter = (raw: string): { readonly title: string | null; readonly body: string } => {
  const end = raw.startsWith('---\n') ? raw.indexOf('\n---\n', 3) : -1;
  if (end < 0) return { title: null, body: raw };
  const line = raw.slice(4, end).split('\n').find(item => item.startsWith('title:'))?.slice(6).trim() ?? '', quote = line[0];
  return { title: (line.length > 1 && (quote === '"' || quote === '\'') && line.endsWith(quote) ? line.slice(1, -1) : line) || null, body: raw.slice(end + 5) };
};
/** MediaWiki as the Markdown the rest of this file reads. Only what the Bitcoin proposals use. */
function fromMediaWiki(raw: string): string {
  const fenced = (inner: string) => `\n\`\`\`code\n${inner.slice(inner.indexOf('>') + 1).trim()}\n\`\`\`\n`, notes = raw.replace(/<ref[^<>]{0,200}\/>/gi, '').replace(/\[\[(?:[^[\]|]{0,300}\|)?([^[\]|]{1,300})\]\]/g, '$1');
  return between(between(between(between(notes, '<!--', '-->'), '<ref', '</ref>'), '<source', '</source>', fenced), '<pre', '</pre>', fenced).split('\n').map(line => {
    const text = line.trimEnd(), marks = /^={2,6}/.exec(text)?.[0];
    if (marks && text.length > 2 * marks.length && text.endsWith(marks)) return `${'#'.repeat(marks.length)} ${text.slice(marks.length, -marks.length).trim()}`;
    return text.replace(/^([*#]{1,6})[:*#]{0,6}[ \t]+/, (_, deep: string) => `${'  '.repeat(deep.length - 1)}- `).replace(/^:{1,6}[ \t]*/, '').replace(/\[https?:\/\/[^\s[\]]{1,1000} ([^[\]]{1,500})\]/g, '$1').replace(/'{2,5}/g, '');
  }).join('\n');
}
/** A title or a heading, no longer than one is. */
const named = (text: string) => { const plain = text.trim(); return plain.length > DOCUMENT_LIMITS.name ? `${plain.slice(0, DOCUMENT_LIMITS.name - 1).trimEnd()}…` : plain; };

export function readDocument(raw: string, format: 'MARKDOWN' | 'MEDIAWIKI' = 'MARKDOWN', fallbackTitle = ''): ReadDocument {
  if (Buffer.byteLength(raw, 'utf8') > DOCUMENT_LIMITS.maxBytes) throw new Error('KNOWLEDGE_DOCUMENT_TOO_LARGE');
  const clean = raw.replace(/\r\n?/g, '\n').replace(UNSEEN, ''), proposal = format === 'MEDIAWIKI' && clean.trimStart().startsWith('<pre>') ? clean.indexOf('</pre>') : -1;
  const wiki = format === 'MEDIAWIKI' ? { title: clean.slice(0, Math.max(proposal, 0)).split('\n').find(line => line.trimStart().startsWith('Title:'))?.trim().slice(6).trim() ?? null, body: fromMediaWiki(clean.slice(proposal < 0 ? 0 : proposal + 6)) } : null, { title, body } = wiki ?? frontMatter(clean);
  const lines: string[] = [];
  let heading: string | null = null, fence: { readonly mark: string; readonly keep: boolean; readonly lines: string[] } | null = null;
  // The words of a link may go on in the next line.
  for (const line of between(between(body, '{/*', '*/}'), '<!--', '-->').replace(/\[([^[\]\n]{0,300})\n[ \t]{0,40}([^[\]\n]{0,300})\](?=\()/g, '[$1 $2]').split('\n')) {
    if (line.length > DOCUMENT_LIMITS.line) throw new Error('KNOWLEDGE_DOCUMENT_TOO_DENSE');
    const mark = /^[ \t]{0,20}(`{3,10}|~{3,10})[ \t]{0,20}([\w-]{0,40})/.exec(line);
    if (fence) {
      if (!mark?.[1]!.startsWith(fence.mark) || mark[2]) { if (fence.lines.length <= DOCUMENT_LIMITS.codeLines) fence.lines.push(line.replace(/[ \t]+$/, '')); continue; }
      // A short block of plain text is a formula or a layout. Source code answers no question of a person here.
      if (fence.keep && fence.lines.length <= DOCUMENT_LIMITS.codeLines) lines.push('', ...fence.lines.filter(item => item.trim()), '');
      fence = null; continue;
    }
    if (mark) { fence = { mark: mark[1]!, keep: ['', 'text', 'math'].includes(mark[2]!), lines: [] }; continue; }
    const bare = line.trim();
    if (/^import ['"]/.test(bare) || bare.startsWith('import ') && bare.includes(' from ') && /['"];?$/.test(bare) || /^export (?:const|default|function) /.test(bare) || bare.startsWith(':::') || bare.includes('--') && bare.includes('|') && /^[|:\- \t]+$/.test(bare)) continue;
    const head = /^(#{1,6})[ \t]+(\S.*)$/.exec(line);
    if (head) { const text = named(inlineText(head[2]!.trimEnd()).replace(/ #{1,10}$/, '')); if (text) { heading ??= text; lines.push('', `${head[1]} ${text}`, ''); } continue; }
    const text = inlineText(line.replace(/^[ \t]*>[ \t]?/, '')).trimEnd();
    // A line that was only a component leaves nothing; a line of attributes of one that spans lines is no text either.
    if (bare && !text.trim() || /^(?:<[A-Z]\w*|\/?>|[a-z]\w*=(?:"[^"]*"|\{.*\})[ \t]?(?:\/?>)?)$/.test(bare)) continue;
    lines.push(text);
  }
  return { title: title && named(inlineText(title)) || heading || fallbackTitle, text: lines.join('\n').replace(/\n{3,}/g, '\n\n').trim() };
}

type Span = { readonly start: number; readonly end: number };
const wordsIn = (text: string) => text.match(/\S+/g)?.length ?? 0;
/** The blocks of a section: a paragraph, a table or a formula is one, and so is each item of a list with the lines under it. */
function blocksOf(text: string, from: number, to: number): Span[] {
  const out: Span[] = []; let start = -1, end = -1;
  const close = () => { if (start >= 0) out.push({ start, end }); start = -1; };
  for (let at = from; at < to;) {
    const next = text.indexOf('\n', at), stop = next < 0 || next > to ? to : next, line = text.slice(at, stop);
    if (!line.trim()) close();
    else { if (/^(?:[-*+]|\d{1,3}[.)])\s/.test(line)) close(); if (start < 0) start = at; end = at + line.trimEnd().length; }
    at = stop + 1;
  }
  close(); return out;
}
/** A block that is too long, cut where a sentence or a line ends. A sentence longer than a passage stays whole. */
function sentencesOf(text: string, span: Span): Span[] {
  const out: Span[] = [], body = text.slice(span.start, span.end); let start = 0, last = 0;
  for (const found of body.matchAll(/(?<=[.!?…]["”')\]]?)\s+(?=["“'([]?[\p{Lu}\d])|\n/gu)) {
    if (/(?:\b(?:e\.g|i\.e|vs|etc|approx|No|Fig)\.)$/.test(body.slice(Math.max(0, found.index - 8), found.index))) continue;
    if (last > start && wordsIn(body.slice(start, found.index)) > PASSAGE_WORDS.target) { out.push({ start: span.start + start, end: span.start + last }); start = last + (/^\s*/.exec(body.slice(last))![0].length); }
    last = found.index;
  }
  if (last > start && wordsIn(body.slice(start)) > PASSAGE_WORDS.target) { out.push({ start: span.start + start, end: span.start + last }); start = last + (/^\s*/.exec(body.slice(last))![0].length); }
  out.push({ start: span.start + start, end: span.end });
  return out;
}
export function passagesOf({ text }: Pick<ReadDocument, 'text'>): Passage[] {
  const sections: { path: readonly string[]; readonly from: number; to: number }[] = [{ path: [], from: 0, to: text.length }], open: { level: number; name: string }[] = [];
  for (const head of text.matchAll(/^(#{1,6}) (.+)$/gm)) {
    const level = head[1]!.length;
    while (open.length && open.at(-1)!.level >= level) open.pop();
    open.push({ level, name: head[2]! });
    sections.at(-1)!.to = head.index; sections.push({ path: open.map(item => item.name), from: head.index + head[0].length, to: text.length });
  }
  const out: Passage[] = []; let blocks = 0;
  const add = (path: readonly string[], start: number, end: number) => { out.push({ ordinal: out.length, section: path.join(' > '), start, end, text: text.slice(start, end) }); };
  for (const { path, from, to } of sections) {
    const parts = blocksOf(text, from, to).flatMap(block => wordsIn(text.slice(block.start, block.end)) > PASSAGE_WORDS.most ? sentencesOf(text, block) : [block]);
    const counts = parts.map(part => wordsIn(text.slice(part.start, part.end)));
    blocks += parts.length;
    if (blocks > DOCUMENT_LIMITS.blocks) throw new Error('KNOWLEDGE_DOCUMENT_TOO_LONG');
    let start = -1, end = -1, words = 0, left = counts.reduce((sum, count) => sum + count, 0);
    parts.forEach((part, index) => {
      const count = counts[index]!;
      // The words that introduce a list ("these are:") stay with it, and a tail too short to stand alone goes with what is before it.
      if (start >= 0 && words + count > PASSAGE_WORDS.most || start >= 0 && words >= PASSAGE_WORDS.target && left >= PASSAGE_WORDS.least && !/:$/.test(text.slice(start, end))) { add(path, start, end); start = -1; words = 0; }
      if (start < 0) start = part.start;
      end = part.end; words += count; left -= count;
    });
    if (start >= 0) add(path, start, end);
  }
  if (out.length > DOCUMENT_LIMITS.maxPassages) throw new Error('KNOWLEDGE_DOCUMENT_TOO_LONG');
  return out;
}
