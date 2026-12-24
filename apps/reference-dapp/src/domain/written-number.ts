// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The readers of one written number shared by FloFi's deterministic readers (the Copilot's authoring and the Jupiter Perps chat): every exact
 * reading of the digits as written, so a number with one reading is read and one with several ("1,000": one, or one thousand) is asked, never guessed.
 */
export const canonicalDecimal = (value: string): string => {
  const [whole, fraction = ''] = value.split('.');
  const trimmed = fraction.replace(/0+$/, '');
  return whole!.replace(/^0+(?=\d)/, '') + (trimmed ? '.' + trimmed : '');
};
/**
 * Every exact reading of one written number: 1.5 / 1,5 as decimals, 1,000 / 1.000 as grouped thousands, 1,000.50 and 1.000,50.
 * BUILD-FLOFI-INTELLIGENCE-001: a thousands group never starts a number with 0 — "0.001" and "0,005" are decimals only, never 1 or 5.
 */
export function amountReadings(token: string): string[] {
  const out: string[] = [];
  if (/^\d+(?:\.\d+)?$/.test(token)) out.push(token);
  if (/^\d+,\d+$/.test(token)) out.push(token.replace(',', '.'));
  if (/^[1-9]\d{0,2}(?:\.\d{3})+$/.test(token) || /^[1-9]\d{0,2}(?:,\d{3})+$/.test(token)) out.push(token.replace(/[.,]/g, ''));
  if (/^[1-9]\d{0,2}(?:,\d{3})+\.\d+$/.test(token)) out.push(token.replace(/,/g, ''));
  if (/^[1-9]\d{0,2}(?:\.\d{3})+,\d+$/.test(token)) out.push(token.replace(/\./g, '').replace(',', '.'));
  return [...new Set(out.map(canonicalDecimal))];
}

/** How many a word is, in Portuguese, English and Spanish, without its accents. */
const COUNT: Readonly<Record<string, number>> = Object.freeze({ zero: 0, um: 1, uma: 1, one: 1, un: 1, uno: 1, una: 1, dois: 2, duas: 2, two: 2, dos: 2, tres: 3, three: 3, quatro: 4, four: 4, cuatro: 4, cinco: 5, five: 5, seis: 6, six: 6, sete: 7, seven: 7, siete: 7, oito: 8, eight: 8, ocho: 8,
  nove: 9, nine: 9, nueve: 9, dez: 10, ten: 10, diez: 10, onze: 11, eleven: 11, once: 11, doze: 12, twelve: 12, doce: 12, treze: 13, thirteen: 13, trece: 13, quatorze: 14, catorze: 14, fourteen: 14, catorce: 14, quinze: 15, fifteen: 15, quince: 15, dezesseis: 16, sixteen: 16, dieciseis: 16,
  dezessete: 17, seventeen: 17, diecisiete: 17, dezoito: 18, eighteen: 18, dieciocho: 18, dezenove: 19, nineteen: 19, diecinueve: 19, vinte: 20, twenty: 20, veinte: 20, veinticinco: 25, trinta: 30, thirty: 30, treinta: 30, quarenta: 40, forty: 40, cuarenta: 40, cinquenta: 50, fifty: 50, cincuenta: 50,
  sessenta: 60, sixty: 60, sesenta: 60, setenta: 70, seventy: 70, oitenta: 80, eighty: 80, ochenta: 80, noventa: 90, ninety: 90, cem: 100, cento: 100, cien: 100, ciento: 100, duzentos: 200, duzentas: 200, doscientos: 200, doscientas: 200, trezentos: 300, trezentas: 300, trescientos: 300, trescientas: 300,
  quatrocentos: 400, quatrocentas: 400, cuatrocientos: 400, quinhentos: 500, quinhentas: 500, quinientos: 500, quinientas: 500, seiscentos: 600, seiscentas: 600, seiscientos: 600, setecentos: 700, setecentas: 700, setecientos: 700, oitocentos: 800, oitocentas: 800, ochocientos: 800, novecentos: 900, novecentas: 900, novecientos: 900 });
const SCALE: Readonly<Record<string, number>> = Object.freeze({ hundred: 1e2, mil: 1e3, thousand: 1e3, k: 1e3, milhao: 1e6, milhoes: 1e6, million: 1e6, millions: 1e6, millon: 1e6, millones: 1e6 });
const HALVES: ReadonlySet<string> = new Set(['meio', 'meia', 'half', 'medio', 'media']), JOINS: ReadonlySet<string> = new Set(['e', 'y', 'and', '-']), ONES: ReadonlySet<string> = new Set(['um', 'uma', 'one', 'un', 'uno', 'una']);
/** Numbers of one language that are everyday words of another ("dos meus USDC", "tell me once"): only right before what they count. */
const SHARED: ReadonlySet<string> = new Set(['dos', 'once', 'doce', 'media', 'medio']), COUNTED = /^(?:min\p{L}*|hor\p{L}*|di[ao]s?|day\p{L}*|seman\p{L}*|week\p{L}*|mes\p{L}*|month\p{L}*|por|percent|%)$/u;
/** A number as a sentence says it. `one`: only "um", "una" or "one", which is an article as often as a number. `percent`: said as a percentage. */
export type SpokenNumber = { readonly value: string; readonly one: boolean; readonly percent: boolean };
/**
 * The numbers of a sentence that are said in words, or in digits with their thousands or their percent sign beside them ("duas horas", "three thousand", "90k", "half a percent"). It only ever answers
 * whether a value that was already given is one the person said: no value, and nothing else of a message, is taken from here.
 */
export function spokenNumbers(text: string): readonly SpokenNumber[] {
  // "Dezinho", "cinquentinha": the same number, said fondly.
  const plain = (word: string): string => { const stem = /^(\p{L}{3,}?)inh[oa]s?$/u.exec(word)?.[1]; return stem === undefined ? word : [stem, `${stem}a`, `${stem}e`].find(own => Object.hasOwn(COUNT, own)) ?? word; };
  const words = (text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().match(/\p{L}+|\d(?:[\d.,]*\d)?|\S/gu) ?? []).map(plain), out: SpokenNumber[] = [];
  const beside = (at: number) => !SHARED.has(words[at]!) || COUNTED.test(words[at + 1] ?? '') || Object.hasOwn(SCALE, words[at + 1] ?? '');
  const counts = (at: number): boolean => Object.hasOwn(COUNT, words[at] ?? '') && beside(at), half = (at: number): boolean => HALVES.has(words[at] ?? '') && beside(at);
  /** What a number may still take after it: "vinte" takes "e cinco", and never "trinta". */
  const takes = (part: number | null, more: number): boolean => part === null || part % 10 === 0 && more < (part % 100 ? 10 : 100);
  /** The scale at a place that a half beside it is half of ("meio milhão", "two and a half million"), or one. */
  const scaleAt = (at: number): number => Object.hasOwn(SCALE, words[at] ?? '') ? SCALE[words[at]!]! : 1;
  /** The number that begins at a place; `figure`: one of its digits' readings. `scale`: the one it ends with ("um milhão"), or one. */
  const read = (at: number, figure: number | null): { readonly value: number; readonly end: number; readonly scale: number } => {
    let whole = 0, last = 1, part = figure, end = figure === null ? at : at + 1, written = figure !== null;
    for (;;) {
      const next = end > at && JOINS.has(words[end] ?? '') ? end + 1 : end, own = words[next] ?? '', scale = Object.hasOwn(SCALE, own) ? SCALE[own]! : null;
      if (scale === 100 && next === end) part = (part ?? 1) * scale;
      else if (scale && next === end) { whole += (part ?? 1) * scale; last = scale; part = null; written = false; }
      else if (counts(next) && !written && takes(part, COUNT[own]!)) part = (part ?? 0) + COUNT[own]!;
      else if (whole && part === null && /^\d+$/.test(own)) { part = Number(own); written = true; }
      else return { value: whole + (part ?? 0), end, scale: part === null ? last : 1 };
      end = next + 1;
    }
  };
  /** How many words of a percent sign stand at a place ("%", "percent", "por cento"). */
  const sign = (at: number): number => words[at] === '%' || words[at] === 'percent' ? 1 : words[at] === 'per' && words[at + 1] === 'cent' || words[at] === 'por' && /^ci?ento$/.test(words[at + 1] ?? '') || words[at] === 'a' && words[at + 1] === 'percent' ? 2 : 0;
  const say = (value: number, end: number, one = false): number => { if (value > 0 && value < 1e15) out.push({ value: canonicalDecimal(String(Number(value.toFixed(6)))), one, percent: sign(end) > 0 }); return end + sign(end); };
  for (let at = 0; at < words.length;) {
    const word = words[at]!;
    if (half(at)) { const by = at + (words[at + 1] === 'a' && scaleAt(at + 2) > 1 ? 2 : 1), scale = scaleAt(by); at = say(0.5 * scale, scale > 1 ? by + 1 : at + 1); continue; }
    // "An hour and a half": the article counts one where a half is added to it.
    if ((word === 'a' || word === 'an') && JOINS.has(words[at + 2] ?? '') && half(words[at + 3] === 'a' ? at + 4 : at + 3)) say(1.5 * scaleAt(at + 1), at + 5);
    const readings = /^\d/.test(word) ? amountReadings(word).map(Number) : counts(at) || word === 'mil' || word === 'hundred' ? [null] : [];
    let last = at + 1;
    for (const figure of readings) {
      const { value, end, scale } = read(at, figure);
      // Digits alone are every other reader's.
      if (figure === null || end > at + 1 || sign(end)) last = Math.max(last, say(value, end, end === at + 1 && ONES.has(word)));
      // "Um e meio por cento", "duas horas e meia", "an hour and a half".
      for (const join of [end, end + 1]) { const rest = words[join + 1] === 'a' ? join + 2 : join + 1; if (!JOINS.has(words[join] ?? '') || !(half(rest) || scale > 1 && HALVES.has(words[rest] ?? ''))) continue;
        // "Um milhão e meio" is half of that million more, and "two and a half million" is that many of them.
        const by = scale > 1 ? 1 : scaleAt(rest + 1), over = say(value * by + 0.5 * scale * by, by > 1 ? rest + 2 : rest + 1); if (scale > 1 || by > 1) last = Math.max(last, over); }
    }
    at = last;
  }
  return out;
}

/** What a message writes, in its order: whom or what, by the key its caller knows it by, or how much, with the word right after the figure. */
export type WrittenPart = { readonly of: string } | { readonly of?: undefined; readonly readings: readonly string[]; readonly word: string };
export type WrittenPair = { readonly of: string; readonly readings: readonly string[]; readonly word: string };
/**
 * Whether one of these amounts is another's in a message: a figure beside somebody is theirs, before or after them as the most of the row has it, and what stands beside nobody (a total, an hour) leaves
 * that as it is. Read by the order alone, so the same in every language. An amount that is no figure of anybody's was corrected, computed or listed apart, and is not told here.
 */
export function figureOfAnother(row: readonly WrittenPart[], typed: readonly { readonly of: string; readonly value: string; readonly word: string }[]): boolean {
  const sides = [-1, 1].map(side => {
    const pairs = row.flatMap((part, at): readonly WrittenPair[] => { const beside = row[at + side]; return part.of !== undefined && beside && beside.of === undefined ? [{ ...beside, of: part.of }] : []; });
    const people = new Set(pairs.map(({ of }) => of)), sum = pairs.reduce((all, { readings }) => all + Number(readings[0]), 0);
    // The total of all of them is nobody's.
    const total = people.size < 2 ? [] : row.flatMap((part, at): readonly WrittenPair[] => part.of === undefined && row[at - side]?.of === undefined && Math.abs(Number(part.readings[0]) - sum) < 1e-9 ? [{ ...part, of: '' }] : []);
    return { pairs: [...pairs, ...total], fit: people.size + typed.filter(({ of }) => people.has(of)).length + Math.min(total.length, 1), tokens: pairs.filter(({ word }) => typed.some(send => send.word === word)).length };
  }), fit = Math.max(...sides.map(side => side.fit)), read = fit ? sides.filter(side => side.fit === fit) : [], tokens = Math.max(...read.map(side => side.tokens));
  const has = ({ readings }: WrittenPair, value: string) => readings.includes(value);
  /** Its own figure, with its own token where the one written is the token of another of these. */
  const theirs = (pairs: readonly WrittenPair[], { of, value, word }: (typeof typed)[number]) => !pairs.some(pair => pair.of === of) || pairs.some(pair => pair.of === of && has(pair, value) && (pair.word === word || !typed.some(other => other.word === pair.word)));
  /** With those of the other way for whoever is paid here and has none this way: "20 to Mariana, and for Ana 10". */
  const near = ({ pairs }: { readonly pairs: readonly WrittenPair[] }) => [...pairs, ...sides.flatMap(side => side.pairs.filter(pair => typed.some(({ of }) => of === pair.of) && !pairs.some(({ of }) => of === pair.of)))];
  // Where both ways read as well, either one that has every amount is enough, and the one with more of the figures written with their token tells whose the others are.
  return !read.some(({ pairs }) => typed.every(send => theirs(pairs, send))) && read.some(side => side.tokens === tokens && typed.some(send => !theirs(side.pairs, send) && near(side).some(pair => pair.of !== send.of && has(pair, send.value))));
}
/** The pairs of a row where people (or tokens) and figures alternate one for one ("10 to Ana and 20 to Mariana", "ETH 3000, BTC 90000"), by their order alone. Null for any other row, which says nothing here. */
export function writtenPairs(row: readonly WrittenPart[]): readonly WrittenPair[] | null {
  if (!row.length || row.length % 2 || row.some((part, i) => (part.of === undefined) !== (row[i % 2]!.of === undefined)) || (row[0]!.of === undefined) === (row[1]!.of === undefined)) return null;
  const pairs = Array.from({ length: row.length / 2 }, (_, i) => Object.assign({}, row[i * 2], row[i * 2 + 1]) as WrittenPair);
  return new Set(pairs.map(pair => pair.of)).size === pairs.length ? pairs : null;
}
/** Whether typed values are the ones a message pairs, paired otherwise: the same figures for the same people, and one of them with another's. A figure that was corrected is none of these. */
export function pairedOtherwise(pairs: readonly WrittenPair[], typed: readonly { readonly of: string; readonly value: string }[]): boolean {
  return pairs.length === typed.length && typed.every(({ of }) => pairs.some(pair => pair.of === of)) && pairs.every(({ readings }) => typed.some(({ value }) => readings.includes(value))) && typed.every(({ value }) => pairs.some(({ readings }) => readings.includes(value)))
    && typed.some(({ of, value }) => !pairs.find(pair => pair.of === of)!.readings.includes(value));
}
