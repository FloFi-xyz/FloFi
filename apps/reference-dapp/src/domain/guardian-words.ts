// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001 (P09): the words people manage Guardians with, in English and Portuguese, read one after the other into typed words. `guardian-intent.ts` decides from
 * them what is asked and `guardian-authoring.ts` what is watched; neither reads the message any other way.
 *
 * The vocabulary is closed, as in `condition-words.ts` and `portfolio-intent.ts`, and that is the rule that decides: a word that is not here is ODD, and a message with one is not claimed.
 * Nobody can list every sentence that is about something else, so a new way to say a thing is added by adding its words. Only words that change nothing are fillers. "Except", "until
 * tomorrow", "automatically", "should I" and "how do I" are no words of this file on purpose: each of them turns the rest into another request.
 *
 * Every word keeps its place in the message, so FloFi's question can point at the number it is about. Pure: no network, clock or wallet.
 */
import type { Comparison } from '../automations/expression.ts';
import type { GuardianRecipe, GuardianType } from '../automations/guardian.ts';
import type { Language } from '../i18n/language.ts';
import { timed, type TimeItem } from './condition-times.ts';
import { conditionLanguage, foldText, wordsOf } from './condition-words.ts';
import { NOT_TICKERS, wordEdits, type PortfolioNetwork, type PortfolioProtocol, type PortfolioUnread } from './portfolio-intent.ts';
import { percentToBps } from './slippage-policy.ts';
import { amountReadings } from './written-number.ts';

/** A number as the person wrote it. `value`: null when it can be read in several ways (`readings`). `symbol`: the asset it counts. */
export type GuardianAmount = { readonly value: string | null; readonly readings: readonly string[]; readonly unit: 'USD' | 'PERCENT' | 'POINTS' | 'ASSET' | 'OTHER' | null; readonly symbol: string | null };
/** What a sentence can measure, before it is known of which kind of position. RATE: "the interest", of a loan or of a deposit. */
export type Figure = 'HEALTH' | 'LTV' | 'LIQUIDATION' | 'COLLATERAL' | 'DEBT' | 'BORROW_RATE' | 'SUPPLY_RATE' | 'RATE' | 'APY' | 'APY_BASE' | 'APY_REWARD' | 'MARKET_LIQUIDITY' | 'VALUE' | 'TVL' | 'FEES' | 'PEG' | 'EXPOSURE' | 'EDGE' | 'LOSS';
/** Words that carry nothing besides what they are. */
type Plain = 'ODD' | 'IF' | 'AND' | 'COMMA' | 'STOP' | 'NOT' | 'ONLY' | 'OWN' | 'ALL' | 'INDEF' | 'THIS' | 'THEM' | 'ONE' | 'LAST' | 'TO' | 'BY' | 'REACH' | 'NEAR' | 'AWAY' | 'UNTIL' | 'KEEP' | 'EACHSIDE' | 'SAMEWIDTH' | 'WORTH'
  | 'LEVEL' | 'CREATE' | 'WANT' | 'MAKE' | 'ENABLE' | 'PAUSE' | 'RESUME' | 'DELETE' | 'SHOW' | 'ASK' | 'STATUS' | 'HISTORY' | 'RECENT' | 'HAPPENED' | 'ATTENTION' | 'PREPARE' | 'QUIET' | 'ANYMORE' | 'RECOVER' | 'ACTIVE' | 'PAUSED'
  | 'PORTFOLIO' | 'DEFI' | 'MARKET' | 'OTHER' | 'PAYS' | 'MORE' | 'BETTER' | 'AVAILABLE' | 'DEVIATES' | 'LOSES' | 'OUT' | 'IN' | 'EVERYWHERE';
/** One member for each name, so a word of a given name has its own type. */
type Each<Names extends string, More = unknown> = { readonly [K in Names]: { readonly k: K } & More }[Names];
type Kind =
  | Each<Plain> /** `apart`: written by FloFi for "only the last part": what follows is said of its own side alone. */ | { readonly k: 'OR'; readonly apart?: true }
  | Each<'GUARD' | 'ALERTS' | 'POSITION' | 'WALLET', { readonly many: boolean }>
  /** VERB: "monitor my loan". NOUN: "monitoring", "monitoramento". BEING: "is being watched". */ | { readonly k: 'WATCH'; readonly form: 'VERB' | 'NOUN' | 'BEING' }
  /** `weak`: "tell me", "I want to know": an alert only beside a condition. */ | { readonly k: 'TELL'; readonly weak: boolean }
  /** `up`: "raise it", "lower it", when the verb says it. */ | { readonly k: 'EDIT'; readonly up?: boolean }
  | { readonly k: 'KIND'; readonly type: GuardianType; readonly many: boolean; /** A deposit ("my USDC deposit"), not the word "yield". */ readonly deposit?: true; /** "Liquidity" by itself: a pool's, or what a market still lends. */ readonly bare?: true }
  /** `plain`: "fees", with nothing that says they are to be collected. `own`: the phrase says whose ("the interest on my loan"). */ | { readonly k: 'FIGURE'; readonly figure: Figure; readonly plain?: true; readonly own?: true } | { readonly k: 'NUM'; readonly n: GuardianAmount }
  /** A stretch of time with nothing said of it, one a condition has to last, one a change is measured over, how often to check, and how often to tell. `after`: "after two hours", which holds
   *  wherever it stands; "monitor it for two hours" would end the watching. */
  | Each<'TIME' | 'SPAN' | 'EVERY' | 'COOL', { readonly minutes: number | null }> | { readonly k: 'HOLD'; readonly minutes: number | null; readonly after?: true } /** "Today", "last week": of what already happened. */ | { readonly k: 'DAYS'; readonly days: number }
  /** `size`: said of an amount ("more than"), not of a level ("above"); after "falls" it is how much, not where to. */ | { readonly k: 'CMP'; readonly comparison: Comparison; readonly size: boolean }
  | { readonly k: 'MOVE'; readonly way: 'UP' | 'DOWN' | 'BOTH'; readonly to: boolean } | { readonly k: 'WHEN'; readonly items: readonly TimeItem[]; readonly unclear: boolean }
  | { readonly k: 'ORD'; readonly place: number } | { readonly k: 'RECIPE'; readonly recipe: GuardianRecipe['kind'] | 'FIX'; /** "Convert my USDC". */ readonly own?: true } | { readonly k: 'SLIPPAGE'; readonly bps: number | null }
  | { readonly k: 'PROTOCOL'; readonly name: PortfolioProtocol } | { readonly k: 'NETWORK'; readonly networks: readonly PortfolioNetwork[] } | { readonly k: 'UNREAD'; readonly unread: PortfolioUnread }
  /** `dollar`: meant to be worth one, by its name; whether it is, its address decides elsewhere. `foreign`: pegged to another currency. */
  | { readonly k: 'ASSET'; readonly symbols: readonly string[]; readonly dollar: boolean; readonly foreign: boolean };
export type GuardianWord = Kind & { readonly at: number; readonly end: number };
export type GuardianWordOf<K extends GuardianWord['k']> = Extract<GuardianWord, { readonly k: K }>;
export const wordsOfKind = <K extends GuardianWord['k']>(words: readonly GuardianWord[], ...kinds: readonly K[]): GuardianWordOf<K>[] => words.filter((w): w is GuardianWordOf<K> => (kinds as readonly string[]).includes(w.k));
export const hasWord = (words: readonly GuardianWord[], ...kinds: readonly GuardianWord['k'][]): boolean => words.some(w => kinds.includes(w.k));
/** Whether the words say that something is the person's: "my", "I hold", their wallet, a position, or a step to prepare. "Close when SOL reaches 150" says none of these: it is an order. */
export const saysOwn = (words: readonly GuardianWord[]): boolean => hasWord(words, 'OWN', 'POSITION', 'DEFI', 'WALLET', 'PORTFOLIO', 'PREPARE') || words.some(w => (w.k === 'FIGURE' || w.k === 'RECIPE') && w.own || w.k === 'RECIPE' && w.recipe === 'REBALANCE');

// ── Numbers ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const START = String.raw`(?<![\p{L}\p{N}])`, END = String.raw`(?![\p{L}\p{N}])`;
const sticky = (source: string) => new RegExp(source, 'uy');
const matchAt = (pattern: RegExp, text: string, from: number): RegExpExecArray | null => { pattern.lastIndex = from; return pattern.exec(text); };
type Read<T> = { readonly value: T; readonly end: number };
type Named = readonly (readonly [number, string])[];
const DIGITS: Named = [[0, 'zero'], [1, 'one|um|uma'], [2, 'two|dois|duas'], [3, 'three|tres'], [4, 'four|quatro'], [5, 'five|cinco'], [6, 'six|seis'], [7, 'seven|sete'], [8, 'eight|oito'], [9, 'nine|nove']];
const TEENS: Named = [[10, 'ten|dez'], [11, 'eleven|onze'], [12, 'twelve|doze'], [13, 'thirteen|treze'], [14, 'fourteen|quatorze|catorze'], [15, 'fifteen|quinze'], [16, 'sixteen|dezesseis'], [17, 'seventeen|dezessete'], [18, 'eighteen|dezoito'], [19, 'nineteen|dezenove']];
const TENS: Named = [[20, 'twenty|vinte'], [30, 'thirty|trinta'], [40, 'forty|quarenta'], [50, 'fifty|cinquenta'], [60, 'sixty|sessenta'], [70, 'seventy|setenta'], [80, 'eighty|oitenta'], [90, 'ninety|noventa']];
const HUNDREDS: Named = [[100, '(?:one |a )?hundred|cem|cento'], [200, 'two hundred|duzent[oa]s'], [300, 'three hundred|trezent[oa]s'], [400, 'four hundred|quatrocent[oa]s'], [500, 'five hundred|quinhent[oa]s'], [600, 'six hundred|seiscent[oa]s'], [700, 'seven hundred|setecent[oa]s'],
  [800, 'eight hundred|oitocent[oa]s'], [900, 'nine hundred|novecent[oa]s']];
const reader = (list: Named) => { const patterns = list.map(([n, words]) => [n, sticky(`(?:${words})${END}`)] as const);
  return (text: string, from: number): Read<number> | null => { for (const [n, pattern] of patterns) if (matchAt(pattern, text, from)) return { value: n, end: pattern.lastIndex }; return null; }; };
const digitAt = reader(DIGITS), teenAt = reader(TEENS), tenAt = reader(TENS), hundredAt = reader(HUNDREDS);
const HALF = sticky(`(?:(?:an? )?half(?: an?)?|mei[oa])${END}`), JOIN = sticky(String.raw`[\s-]+(?:(?:and|e)\s+)?`), AND_HALF = sticky(String.raw`\s+(?:and|e)\s+`), POINT = sticky(String.raw`\s+(?:point|ponto|virgula)\s+`), GAP = sticky(String.raw`\s+`);
/** "ten", "twenty-four", "vinte e quatro", "one and a half", "um e meio", "one point five", "um vírgula cinco", as an exact decimal. */
function spelledAt(text: string, from: number): Read<string> | null {
  if (matchAt(HALF, text, from)) return { value: '0.5', end: HALF.lastIndex };
  let total = 0, end = from;
  const next = (pattern = JOIN): number | null => end === from ? from : matchAt(pattern, text, end) ? pattern.lastIndex : null;
  const add = (read: (text: string, at: number) => Read<number> | null): boolean => { const start = next(), found = start === null ? null : read(text, start); if (found) { total += found.value; end = found.end; } return found !== null; };
  add(hundredAt);
  if (!add(teenAt)) { add(tenAt); add(digitAt); }
  if (end === from) return null;
  const half = next(AND_HALF), point = next(POINT);
  if (half !== null && matchAt(HALF, text, half)) return { value: `${total}.5`, end: HALF.lastIndex };
  let decimals = '';
  for (let start = point; start !== null;) { const digit = digitAt(text, start); if (!digit) break; decimals += digit.value; end = digit.end; start = next(GAP); }
  return { value: decimals ? `${total}.${decimals}` : String(total), end };
}
const WRITTEN = sticky(String.raw`(us\$|r\$|\$|€|£|usd\s)?\s*(\d[\d.,]*\d|\d)`), MORE_THAN = sticky(String.raw`\+`);
const SCALES: readonly (readonly [RegExp, number])[] = [[sticky(String.raw`\s?(?:billions?|bilhao|bilhoes|bn|bi|b)${END}`), 9], [sticky(String.raw`(?:\s?(?:millions?|milhao|milhoes|mln|mm|mi)|m)${END}`), 6], [sticky(String.raw`\s?(?:thousands?|mil|k)${END}`), 3]];
/** Coins meant to be worth a dollar, by name alone: enough to know what a sentence is about, never what a coin is. */
const DOLLARS = 'usdc\\.e|usdc|usdt|tether|dai|usdg|pyusd|usds|usde|usdbc|usdtb|gho|frax|lusd|crvusd|rlusd|fdusd|tusd|musd', FOREIGN = 'eurc|eurs|brs';
const SYMBOLS = `${DOLLARS}|${FOREIGN}|susds|susde|eth|ether|weth|wsteth|steth|reth|cbeth|weeth|ezeth|btc|bitcoin|wbtc|cbbtc|tbtc|lbtc|sol|wsol|jitosol|msol|jup|bonk|wif|pyth|jto|kmno|link|uni|arb|aero|ldo|pepe`;
const UNITS: readonly (readonly [RegExp, GuardianAmount['unit'] | 'BASIS'])[] = [[sticky(String.raw`\s*-?(?:percent(?:age)?[- ]points?|%[- ]points?|pontos? percentua(?:l|is)|pontos? de porcentagem|p\.\s?p\.?|pps?|points?|pontos?|pts?)(?![\p{L}\p{N}]|[- ]base)`), 'POINTS'],
  [sticky(String.raw`\s*(?:bps|basis points?|pontos?[- ]base)${END}`), 'BASIS'], [sticky(String.raw`\s*(?:%|(?:percent|per cent|pct|por ?cento)${END})`), 'PERCENT'], [sticky(String.raw`\s*(?:de\s+)?(?:us dollars?|usd|dollars?|dolar(?:es)?|bucks)${END}`), 'USD'],
  [sticky(String.raw`\s*(?:€|£|(?:reais|real|brl|euros?|eur|gbp|pounds?|libras?|gwei|sats?)${END})`), 'OTHER']];
const COUNTED = sticky(String.raw`\s*(?:de\s+)?\$?(${SYMBOLS})${END}`);
/** `value` with its point moved `places` digits to the right (or to the left), exactly. */
export function shiftedDecimal(value: string, places: number): string {
  const [whole = '0', fraction = ''] = value.split('.'), point = whole.length + places, digits = point > 0 ? (whole + fraction).padEnd(point, '0') : '0'.repeat(1 - point) + whole + fraction, cut = Math.max(point, 1);
  const left = digits.slice(0, cut).replace(/^0+(?=\d)/, ''), right = digits.slice(cut).replace(/0+$/, '');
  return right ? `${left}.${right}` : left;
}
const canonicalSymbol = (written: string): string => { const symbol = written.toUpperCase(); return symbol === 'TETHER' ? 'USDT' : symbol === 'ETHER' ? 'ETH' : symbol === 'BITCOIN' ? 'BTC' : symbol; };
/** The number at a place, with its thousands and its unit. `bare`: written in words and with no unit after it, so it only counts where a number is expected. */
function numberAt(text: string, from: number, language: Language): Read<GuardianAmount> & { readonly bare: boolean } | null {
  const written = matchAt(WRITTEN, text, from), words = written ? null : spelledAt(text, from);
  if (!written && !words) return null;
  const start = written ? WRITTEN.lastIndex : words!.end, prefix = written?.[1]?.trim();
  let end = start, places = 0, thousand = false, unit: GuardianAmount['unit'] = !prefix ? null : /^(?:us\$|\$|usd)$/.test(prefix) ? 'USD' : 'OTHER', symbol: string | null = null;
  const take = (pattern: RegExp) => { const found = matchAt(pattern, text, end); if (found) end = pattern.lastIndex; return found; };
  for (const [pattern, digits] of SCALES) { const said = take(pattern); if (said) { places = digits; thousand = said[0].trim() === 'mil'; break; } }
  take(MORE_THAN);
  for (const [pattern, kind] of UNITS) if (take(pattern)) { unit = kind === 'BASIS' ? 'POINTS' : unit && unit !== kind ? 'OTHER' : kind; if (kind === 'BASIS') places -= 2; break; }
  const counted = unit ? null : take(COUNTED);
  if (counted) { unit = 'ASSET'; symbol = canonicalSymbol(counted[1]!); }
  const raw = written ? amountReadings(written[2]!) : [words!.value], grouped = written && /^[1-9]\d{0,2}(?:,\d{3})+$/.test(written[2]!) ? 'EN' : written && /^[1-9]\d{0,2}(?:\.\d{3})+$/.test(written[2]!) ? 'PT' : null;
  // Thousands grouped as the sentence's own language groups them have one reading; as the other one does, they are asked.
  const chosen = raw.length > 1 && grouped === language ? raw.filter(reading => !reading.includes('.') && reading.length > 3) : raw;
  // "100 mil" is a hundred thousand in Portuguese, and to most people who write it in English a hundred million.
  const readings = chosen.flatMap(reading => (thousand && written && language === 'EN' ? [3, 6] : [places]).map(digits => shiftedDecimal(reading, digits)));
  return { value: { value: readings.length === 1 ? readings[0]! : null, readings, unit, symbol }, end, bare: words !== null && end === start };
}

// ── Times ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const UNIT_WORDS = 'minutes?|mins?|minutos?|m|hours?|hrs?|horas?|h|days?|dias?|d|weeks?|semanas?|w';
const TIME_UNIT = sticky(String.raw`\s*-?(?:(?:consecutive|straight|full|seguid[oa]s?|consecutiv[oa]s?)\s+)?(${UNIT_WORDS})(?=\d|${END})`), EXTRA_MINUTES = sticky(String.raw`\s*(?:(?:and|e)\s+)?(\d{1,2})(?:\s*(?:minutes?|mins?|minutos?|m))?${END}`), HALF_MORE = sticky(String.raw`\s+(?:and|e)\s+(?:a\s+half|meia|meio)${END}`);
const TIME_COUNT = sticky(String.raw`(\d+(?:[.,]\d+)?)\+?|(?:an?|um|uma)(?=\s+(?:hour|day|week|minute|hora|dia|semana|minuto)${END})`);
const minutesIn = (unit: string) => /^m/.test(unit) ? 1 : /^h/.test(unit) ? 60 : /^d/.test(unit) ? 1_440 : 10_080;
/** "2h", "ten minutes", "an hour and a half", "2h30", "meia hora": in minutes, or null when it is no whole number of them. */
function timeAt(text: string, from: number): Read<number | null> | null {
  const digits = matchAt(TIME_COUNT, text, from), words = digits ? null : spelledAt(text, from), count = digits ? digits[1]?.replace(',', '.') ?? '1' : words?.value, unit = count === undefined ? null : matchAt(TIME_UNIT, text, digits ? TIME_COUNT.lastIndex : words!.end);
  if (count === undefined || !unit) return null;
  let end = TIME_UNIT.lastIndex, minutes = Number(count) * minutesIn(unit[1]!);
  if (matchAt(HALF_MORE, text, end)) { end = HALF_MORE.lastIndex; minutes += minutesIn(unit[1]!) / 2; } else if (/^h/.test(unit[1]!)) { const more = matchAt(EXTRA_MINUTES, text, end); if (more) { end = EXTRA_MINUTES.lastIndex; minutes += Number(more[1]); } }
  return { value: Number.isInteger(minutes) && minutes > 0 ? minutes : null, end };
}
const AT_LEAST = String.raw`(?:(?:at least|more than|over|longer than|upwards of|a minimum of|pelo menos|no minimo|mais de|mais que|acima de)\s+)?`, LATER = sticky(String.raw`\s+(?:straight|in a row|consecutively|continuously|nonstop|non-stop|or more|or longer|seguid[oa]s?|consecutiv[oa]s?|sem parar|direto|ou mais)${END}`);
const LEADS: readonly (readonly [RegExp, 'HOLD' | 'SPAN' | 'EVERY' | 'COOL'])[] = [
  [sticky(String.raw`${START}(?:(?:at most|no more(?: often)? than|only|max(?:imum)?|no maximo|so|apenas|somente)\s+)?(?:once|one (?:time|alert|notification|message)|uma vez|uma? (?:alerta|aviso|notificacao|mensagem))\s+(?:per|every|each|por|ao|a cada|cada|(?=an?\s)|a\s+(?=day|week))\s*`), 'COOL'],
  [sticky(String.raw`${START}(?:(?:check(?:ed|ing|s)?|chec\w+|verifi\w+|confer\w+|look(?:ing)?|olh\w+)\s+)?(?:(?:it|them|isso|ele)\s+)?(?:every|each|a cada|cada)\s+`), 'EVERY'],
  [sticky(String.raw`${START}(?:within|in|over|during|em|nas?|nos?|dentro de|ao longo d[aeo]s?)\s+(?:(?:the|a|an)\s+)?(?:last|past|ultim[oa]s?)\s+`), 'SPAN'], [sticky(String.raw`${START}(?:within|in|over|em|dentro de)\s+(?:(?:less than|under|menos de)\s+)?`), 'SPAN'],
  [sticky(String.raw`${START}(?:for|during|por|durante|ha|faz|after|depois de|apos|lasting|sustained for|lasts?|dur(?:a|ar|e))\s+${AT_LEAST}`), 'HOLD']];
const AFTER = /^(?:after|depois de|apos)/;
const HOURLY = sticky(`${START}(?:hourly|de hora em hora)${END}`), ONE_UNIT = sticky(String.raw`(hour|day|week|hora|dia|semana)${END}`);
type Ended = Kind & { readonly end: number };
/** A phrase about time that begins here. */
function phraseAt(text: string, from: number): Ended | null {
  if (matchAt(HOURLY, text, from)) return { k: 'EVERY', minutes: 60, end: HOURLY.lastIndex };
  for (const [lead, k] of LEADS) {
    if (!matchAt(lead, text, from)) continue;
    const start = lead.lastIndex, single = k === 'HOLD' ? null : matchAt(ONE_UNIT, text, start), time = single ? { value: minutesIn(single[1]!), end: ONE_UNIT.lastIndex } : timeAt(text, start);
    // "Every day" is a schedule of its own, never how often to check.
    if (!time || k === 'EVERY' && (time.value ?? 0) >= 1_440) continue;
    const end = matchAt(LATER, text, time.end) ? LATER.lastIndex : time.end;
    return k === 'HOLD' ? { k, minutes: time.value, ...AFTER.test(text.slice(from, start)) ? { after: true as const } : {}, end } : { k, minutes: time.value, end } as Ended;
  }
  return null;
}

// ── The dictionary ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
type Here = { /** The words before it, fillers left out. */ readonly words: readonly GuardianWord[]; readonly raw: string; readonly before: string; readonly after: string; readonly language: Language };
/** FILL: a word that changes nothing. Null: not here; the next rule is tried. */
type Made = Kind | 'FILL' | null;
type Rule = { readonly pattern: RegExp; readonly make: (match: RegExpExecArray, here: Here) => Made };
const sign = (source: string, make: Kind): Rule => ({ pattern: sticky(source), make: () => make });
const said = (source: string, make: Made | ((match: RegExpExecArray, here: Here) => Made)): Rule => ({ pattern: sticky(`${START}(?:${source})${END}`), make: typeof make === 'function' ? make : () => make });
const plain = (k: Plain, source: string): Rule => said(source, { k } as Kind);
const figure = (name: Figure, source: string): Rule => said(source, match => ({ k: 'FIGURE', figure: name, ...MINE.test(match[0]) ? { own: true as const } : {} }));
const compares = (comparison: Comparison, size: boolean, source: string): Rule => said(source, { k: 'CMP', comparison, size });
const IMPERATIVE = /^(?:raise|lower|bump(?: up)?|change|move|shift|increase|decrease|reduce|aument(?:e|a|ar)|diminu(?:a|i|ir)|baix(?:e|a|ar)|suba|subir|sobe|mud(?:e|a|ar)|reduz(?:a|ir)?)$/;
const MINE = /(?<![\p{L}\p{N}])(?:my|our|i|eu|meus?|minhas?|noss[oa]s?)(?![\p{L}\p{N}])/u;
const plural = (text: string) => /(?:[^s]s|oes)$/.test(text);
const kind = (type: GuardianType, source: string, more: { readonly deposit?: true; readonly bare?: true } = {}): Rule => said(source, match => ({ k: 'KIND', type, many: plural(match[0]), ...more }));
const JOINS: ReadonlySet<GuardianWord['k']> = new Set(['AND', 'OR', 'COMMA', 'STOP']);
/** Whether a verb can open the message here: only politeness came before. */
const opening = (words: readonly GuardianWord[]) => words.every(w => w.k === 'WANT' || JOINS.has(w.k));
const lastKind = (words: readonly GuardianWord[]) => words.at(-1)?.k;
/**
 * Something to prepare: said after "prepare", or once a condition is over, where only an outcome can follow. Inside a condition "pagar" is what a market does, and anywhere else the same word is an
 * order of another reader's. `opens`: the forms that may also begin the message ("rebalance my pool", "repay my loan if ..."). Once a step is named, "deposit" after it is what it is about.
 */
const recipe = (name: GuardianRecipe['kind'] | 'FIX', source: string, opens: RegExp | null = null): Rule => said(source, (m, { words }) => {
  const from = words.findLastIndex(w => w.k === 'PREPARE' || w.k === 'IF' || JOINS.has(w.k)), since = words.findLastIndex(w => w.k === 'IF'), after = words.findLastIndex(w => w.k === 'PREPARE') > since || since >= 0 && JOINS.has(lastKind(words)!);
  return !words.slice(from + 1).some(w => w.k === 'RECIPE') && (after || opens?.test(m[0]) && opening(words)) ? { k: 'RECIPE', recipe: name, ...MINE.test(m[0]) ? { own: true as const } : {} } : null; });
const GUARDIAN = 'guardi(?:ans?|ao|oes|aes|aos|as?|an[oa]s?)', WATCHED = `${GUARDIAN}|alerts?|alertas?|monitoramentos?|monitoring`, ME = '(?:me|us)';
const RANGE = String.raw`(?:(?:its|the|my|their|a|sua|seu|minha|meu|price|liquidity|current)\s+){0,6}(?:range|faixa|intervalo|limites?)(?:\s+(?:de preco|de liquidez))?`;
const NUMBER_NEXT = String.raw`\s+(?:(?:us\$|\$)?\d|(?:${[DIGITS, TEENS, TENS, HUNDREDS].flatMap(list => list.map(([, words]) => words)).join('|')}|mil)${END})`;
/** "With 0.5% slippage", "slippage de 0,5%". Tried before any number, which would take the percentage for itself. */
const SLIPPAGE = String.raw`(?:(?:with|com|at|and|e|a)\s+)?(?:(?:a|an|max|maximum|uma?|maxim[oa]|de|of|no maximo|at most|up to|ate)\s+){0,6}(?:(\d+(?:[.,]\d+)?)\s*%\s*(?:(?:max(?:imum)?|de|of)\s+){0,6}(?:slippage|derrapagem)|(?:slippage|derrapagem)[^\d%,;.]{0,16}(\d+(?:[.,]\d+)?)\s*%)`;
/**
 * In the order they are tried at each place: whole phrases before the words they are made of. Words that may come several times before the one that matters are bounded (`{0,6}`), and no choice
 * is in a group twice: otherwise a message that repeats a word ("a a a a ...") would be tried in every possible way.
 */
const RULES: readonly Rule[] = [
  sign(String.raw`(?:[.!?]+|…)(?=\s|$)|\n`, { k: 'STOP' }), sign(String.raw`[,;:]|[-–—](?=\s)`, { k: 'COMMA' }), sign('&', { k: 'AND' }), sign(String.raw`\|\|`, { k: 'OR', apart: true }),
  sign('<=|≤', { k: 'CMP', comparison: 'LTE', size: false }), sign('>=|≥', { k: 'CMP', comparison: 'GTE', size: false }),
  sign('<', { k: 'CMP', comparison: 'LT', size: false }), sign('>', { k: 'CMP', comparison: 'GT', size: false }), sign(String.raw`±|\+\s?\/\s?-`, { k: 'EACHSIDE' }),

  // Phrases that say one thing together: "goes out of range", "close to being liquidated", "loses its peg".
  figure('EDGE', String.raw`(?:edges?|bounds?|boundar(?:y|ies)|borders?|limits?|ends?)\s+of\s+${RANGE}|(?:range|price)\s+(?:edges?|limits?|bounds?|boundar(?:y|ies))|bordas?(?:\s+d[ao]\s+${RANGE})?|`
    + String.raw`(?:limites?|fim)\s+d[ao]\s+(?:faixa|intervalo|range)|edges?`),
  plain('OUT', String.raw`(?:(?:go(?:es)?|going|went|gets?|moves?|moving|falls?|drops?|slips?|drifts?|ends? up|stays?|remains?)\s+)?(?:out of|outside(?: of)?|off|beyond)\s+${RANGE}|`
    + String.raw`(?:leaves?|leaving|left|exits?|exiting)\s+(?:${RANGE}|it)|out-of-range|(?:stops?|no longer)\s+(?:earning|collecting)(?:\s+fees)?|`
    + String.raw`(?:par(?:a|ar|e)|deix(?:a|ar|e))\s+de\s+(?:render|ganhar|gerar|receber)(?:\s+taxas)?|fora\s+(?:d[aeo]\s+)?${RANGE}|sa(?:i|ir|irem|ia|iam|iu|em)\s+(?:(?:fora\s+)?d[aeo]\s+${RANGE}|del[ea])`),
  // "A range alert", "um alerta de faixa": what it tells is that the price left.
  plain('OUT', String.raw`range(?=\s+(?:alerts?|${GUARDIAN}|monitoring)${END})|(?<=(?:alertas?|avisos?|monitoramento|${GUARDIAN})\s+d[ea]\s+)(?:faixa|intervalo)`),
  plain('IN', String.raw`(?:(?:go(?:es)?|comes?|gets?|moves?|returns?|stays?)\s+)?(?:back\s+)?(?:in|into|inside|within|to)\s+${RANGE}(?:\s+again)?|in-range|`
    + String.raw`(?:volt(?:ar|a|ou|e|em|arem)|retorn(?:ar|a|e)|entr(?:ar|a|e))\s+(?:a[os]?|para\s+[ao]|pra\s+[ao]|n[ao]|de novo n[ao])\s+${RANGE}|(?:dentro\s+d[ao]|n[ao])\s+${RANGE}`),
  figure('LIQUIDATION', String.raw`(?:(?:i|we|eu)\s+)?(?:(?:being|be|am|are|get(?:s|ting)?|to|ser|for)\s+){0,6}(?:liquidat(?:ed|ion)|liquidad[oa]s?|liquidacao|`
    + String.raw`liquidar)(?!\s+price)(?:\s+(?:risk|proximity|distance|threshold|point))?|(?:distance|distancia)\s+(?:to|from|ate|para|d[aeo])\s+(?:a\s+|ser\s+)?(?:liquidation|liquidacao|liquidad[oa])`),
  said('(?:(?:my|the|its|o|meu)\\s+)?(?:liquidation price|preco de liquidacao)', (_, { words }) => lastKind(words) === 'NEAR' ? { k: 'FIGURE', figure: 'LIQUIDATION' } : null),
  said('(?:at|in) (?:risk|danger)(?! of )|em (?:risco|perigo)(?! de )', (_, { words }) => hasWord(words, 'IF') ? { k: 'FIGURE', figure: 'LIQUIDATION' } : null),
  plain('NEAR', String.raw`(?:(?:get(?:s|ting)?|comes?|coming|too|very|ficar|fique|chegar|chegue|muito)\s+){0,6}(?:close(?:r)?\s+to|closer|near(?:s|ing)?(?:\s+to)?|approach(?:es|ing)?|about\s+to|`
    + String.raw`(?:at|the|in|a)\s+(?:risk|danger)\s+of|risks?\s+of|on the verge of|perto(?:\s+d[aeo]s?)?|proxim[oa]s?(?:\s+(?:d[aeo]s?|a))?|prestes\s+a|(?:em\s+)?(?:risco|perigo)\s+de|`
    + String.raw`(?:se\s+)?aproxim(?:a|ar|e|em|arem|ando)(?:-se)?(?:\s+d[aeo])?|before|antes\s+d[aeo])`),
  plain('LOSES', String.raw`(?:los(?:es?|ing|t)|break(?:s|ing)?|slip(?:s|ping)?(?:\s+(?:off|from))?|(?:goes?|going|falls?|trades?|trading)\s+(?:off|below|away from)|off|fora\s+d[aeo]|`
    + String.raw`perd(?:e|er|erem|a|am|eu)|sa(?:i|ir|irem|ia|iam)\s+d[ae]|fog(?:e|ir|irem|em)\s+d[ae]|quebr(?:a|ar|e))(?=\s+(?:(?:its|their|the|a|sua|o|seu)\s+)?(?:\w+\s+)?(?:peg|paridade)${END})`),
  figure('PEG', String.raw`(?:events?\s+of\s+|eventos?\s+de\s+|perdas?\s+d[ae]\s+|losses?\s+of\s+)?(?:de-?\s?|un)?peg(?:s|ged|ging)?(?:\s+(?:events?|risks?|losses?))?|`
    + String.raw`(?:(?:from|off|to|d[aeo]|its|their|the|a|sua|o|seu)\s+){0,6}(?:(?:dollar|usd|dolar|1:1)\s+)?(?:peg|paridade)|(?:from|d[eo]|off)\s+(?:the\s+)?(?:us)?\$\s?1(?:[.,]00?)?(?![\d.,]*\d)|`
    + String.raw`(?:from|d[eo])\s+(?:one|1|um|a|the)\s+(?:us\s+)?(?:dollar|dolar)|from the dollar|do dolar`),
  plain('DEVIATES', String.raw`(?:se\s+)?(?:deviat(?:e|es|ed|ing|ion|ions)|desvi(?:a|ar|arem|e|em|o|os|ou|ando)|stray(?:s|ing)?|drift(?:s|ing)?|afast(?:a|ar|arem|e|em)|descol(?:a|ar|arem|e|em)|distanci(?:a|ar|e))(?:-se)?`),
  plain('RECOVER', String.raw`(?:(?:gets?|goes?|comes?|ficar|estiver|tudo)\s+){0,6}(?:back to normal|recover(?:s|ed|y|ies)?|returns? to normal|normali[sz]es?|resolved|normal again|healthy again|`
    + String.raw`volt(?:ar|e|a|arem)(?:\s+(?:ao|para o|pro)\s+normal)?|normaliz(?:ar|e|a|arem)|recuper(?:ar|e|a|arem|acao)|resolvid[oa]|regain(?:s|ed)?(?:\s+(?:its|the)\s+peg)?|back)(?=\s*(?:$|[.!?,]|too|also|again|tambem))`),
  plain('QUIET', String.raw`(?:without|no|with no|zero)\s+(?:(?:any|notifying|alerting|telling|messaging|warning|pinging)\s+){0,6}(?:me|us|notifications?|alerts?|messages?)|silent(?:ly)?|quietly|`
    + String.raw`(?:do not|don'?t|never)\s+(?:want to be\s+|need to\s+)?(?:notif(?:y|ied)|alert(?:ed)?|tell|told|message|warn|ping)(?:\s+(?:me|us))?|`
    + String.raw`sem\s+(?:me\s+)?(?:avis\w+|notific\w+|alert\w+|mensage\w+)(?:\s+me)?|silenciosamente|em silencio|nao\s+(?:(?:precisa|quero|e|que|ser|me|preciso)\s+){0,6}(?:avis\w+|notifi\w+|alert\w+)(?:-me|\s+me)?`),
  // "Do not monitor it anymore", "não monitore mais". In a condition it only repeats the "not".
  said('any ?more|mais', (m, { words, after }) => hasWord(words, 'QUIET', 'PAUSE', 'NOT') && (m[0] !== 'mais' || ['WATCH', 'QUIET', 'PAUSE'].includes(lastKind(words)!) || /^\s*(?:$|[.!?,]|(?:sobre|d[aeo]s?|n[ao]s?)\s)/.test(after)) ? hasWord(words, 'IF') ? 'FILL' : { k: 'ANYMORE' } : null),

  // Telling and watching.
  said(String.raw`(?:notify|alert|ping|warn|message|inform|remind|text|call|nudge)\s+${ME}|let\s+${ME}\s+know|hit\s+${ME}\s+up|(?:give|drop|shoot)\s+${ME}\s+(?:an?\s+)?(?:alert|notification|heads?[- ]?up|warning|shout|ping|nudge|call|line|note|message)|`
    + String.raw`send\s+${ME}\s+(?:an?\s+)?(?:alert|notification|message|warning|ping|note)|(?:be|get|being|receive)\s+(?:notified|alerted|told|warned|pinged|informed)|`
    + String.raw`(?:get|receive)\s+(?:an?\s+)?(?:alerts?|notifications?)|(?:notifying|alerting|warning|telling|messaging|pinging)\s+${ME}|sending\s+${ME}\s+(?:an?\s+)?(?:alerts?|notifications?|messages?)|`
    + String.raw`(?:that|which|to|will|should)\s+(?:notif(?:y|ies)|alerts?|warns?|tells?|pings?|messages?)\s+${ME}|(?:that|which|to|will)\s+lets?\s+${ME}\s+know|notify|warn|`
    + String.raw`(?:me|nos)\s+(?:avis(?:e|a|ar|em)|notifi(?:que|ca|car|quem)|alert(?:e|a|ar|em)|inform(?:e|a|ar)|lembr(?:e|a|ar)|cham(?:e|a|ar|em))|cham(?:e|a)-(?:me|nos)|`
    + String.raw`(?:avis(?:e|a|ar|em|ando)|notifi(?:que|ca|car|quem|cando)|alert(?:e|ar|em|ando)|inform(?:e|ar))(?:-(?:me|nos)|\s+(?:me|a gente|nos))?|alerta(?:-me|\s+me)|`
    + String.raw`(?:me\s+)?(?:mand(?:e|a|ar)|envi(?:e|a|ar))\s+(?:me\s+)?(?:uma?\s+)?(?:alerta|aviso|notificacao|mensagem)|(?:me\s+)?d(?:e|a|ar)\s+(?:me\s+)?um\s+(?:alerta|aviso|toque|alo|sinal)|ser\s+(?:avisad[oa]|notificad[oa]|alertad[oa])|`
    + String.raw`receber\s+(?:uma?\s+|os\s+)?(?:alertas?|avisos?|notificac(?:ao|oes))`,
  (_, { words }) => hasWord(words, 'HAPPENED') ? 'FILL' : { k: 'TELL', weak: false }),
  plain('STATUS', String.raw`tell\s+${ME}\s+(?:more\s+)?about|(?:me\s+)?(?:fal(?:e|a|ar)|cont(?:e|a|ar))\s+(?:mais\s+)?(?:sobre|d[ao])`),
  said(String.raw`tell\s+${ME}|(?:to|want to|wanna)\s+know|me\s+(?:diga|diz|dizer|fale|fala|falar|conte|conta|contar)|diga-me|saber`, { k: 'TELL', weak: true }),
  // "Start monitoring it again", "volte a monitorar": what follows is what was being watched.
  plain('RESUME', String.raw`(?:continue|keep)(?:\s+to)?(?=\s+(?:monitor|watch|track)\w*\s[^.!?]*\sagain)|continue(?:\s+to)?(?=\s+(?:monitor|watch|track))|`
    + String.raw`(?:continu(?:a|e|ar)(?:\s+a)?|volt(?:a|e|ar)\s+a)(?=\s+(?:monitor|acompanh|vigi))|(?:start|begin|comec(?:e|a|ar)(?:\s+a)?)(?=\s[^.!?]*\s(?:again|de novo|novamente))`),
  said(String.raw`(?:keep|keeping)\s+(?:(?:an?|a close|close|your|a watchful)\s+){0,6}(?:eyes?|watch|tabs|track)\s+(?:on|of|over)|(?:keep|start|begin)\s+(?:monitoring|watching|tracking)|monitor|`
    + String.raw`monitors|watch(?:es)?(?:\s+over)?|tracks?|follow(?![\s-]*ups?)|guard|protect|look\s+(?:after|out\s+for)|observe|supervise|prote(?:ja|ge|ger)|monitor(?:e|a|ar|em|o)|`
    + String.raw`acompanh(?:e|a|ar|em)|vigi(?:e|a|ar|em)|observ(?:e|a|ar)|(?:(?:fi(?:ca|que|car)|mant(?:em|er|enha))\s+)?(?:de|um|o)\s+olho|cuid(?:a|e|ar)|tom(?:a|e|ar)\s+conta|supervision(?:a|e|ar)|`
    + String.raw`rastre(?:ia|ie|ar)|comec(?:a|e|ar)\s+a\s+(?:monitorar|acompanhar|vigiar)`, { k: 'WATCH', form: 'VERB' }),
  said('(?:if|when|in case|se|quando|caso) (?:anything|something|algo|alguma coisa|qualquer coisa) (?:happens?|changes?|goes wrong|comes up|acontec(?:er|a|e)|mudar?|mude|der errado|'
    + 'der ruim)(?: (?:to|with|on|in|com|a|n[ao]s?))?|(?:se|quando|caso) (?:acontec(?:er|a)|mud(?:ar|e)|der) (?:algo|alguma coisa|qualquer coisa)(?: errad[oa])?(?: (?:com|n[ao]s?))?', { k: 'WATCH', form: 'VERB' }),
  said('monitoring|monitoramentos?|monitorizacao|acompanhamentos?|vigilancia|watching|tracking|monitorando|acompanhando|vigiando|observando', { k: 'WATCH', form: 'NOUN' }),
  said('(?:being |sendo )?(?:monitored|watched|tracked|guarded|monitorad[oa]s?|acompanhad[oa]s?|vigiad[oa]s?)', { k: 'WATCH', form: 'BEING' }),
  said(GUARDIAN, m => ({ k: 'GUARD', many: plural(m[0]) })),

  // What happened, and what asks for the person.
  plain('HAPPENED', String.raw`what(?:'s|\s+has|\s+is)?\s+(?:happened|triggered|fired|went off|new)|o\s+que\s+(?:aconteceu|houve|rolou|disparou|ha de novo)`),
  said(String.raw`(?:when|what|has|have|did)(?:\s+(?:did|was|were|has|have))?(?=\s+(?:(?:my|the|this|that|any|last|\w+)\s+){0,4}(?:${GUARDIAN}|alerts?|it|they|you)\s)|`
    + String.raw`(?:o\s+que|quando)(?=\s+(?:(?:o|a|os|as|meu|meus|\w+)\s+){0,5}(?:encontrou|achou|detectou|pegou|viu|avisou|alertou|disparou|dispararam|avisaram|`
    + String.raw`encontraram)${END})`, (m, { words, after }) => opening(words) && /(?:did|has|have|was|were|quando|que)$/.test(m[0]) && !/^\s+(?:i|you)\s/.test(after) ? { k: 'HAPPENED' } : null),
  said('find|found|detect(?:ed)?|catch|caught|see(?=\\s*(?:$|[?.!]|today|yesterday|this|last))|encontr(?:ou|aram)|achou|detectou|pegou|viu|fire[ds]?|trigger(?:ed)?|gone off|go(?:es)? off|went off|'
    + 'alerted(?: me)?|avis(?:ou|aram)(?: me)?|alert(?:ou|aram)(?: me)?|dispar(?:ou|aram)|alert me|do|done|last(?= alert me)', (_, { words }) => hasWord(words, 'HAPPENED') ? 'FILL' : null),
  said('(?:pela|for the)? ?(?:ultima|last) (?:vez|time)', (_, { words }) => hasWord(words, 'HAPPENED') ? 'FILL' : null),
  said('(?:alerted|fired|triggered|went off|notified me|avisou|alertou|disparou|dispararam|avisaram)', (_, { words }) => hasWord(words, 'IF') ? null : { k: 'HAPPENED' }),
  plain('HISTORY', String.raw`histor(?:y|ies|ico|icos|ial)|logs?|activit(?:y|ies)|atividades?|registros?|timeline`),
  plain('RECENT', String.raw`(?:(?:the|my|any|o|a|os|as)\s+)?(?:last|latest|recent|past|previous|earlier|most recent)(?=\s+(?:\w+\s+)?(?:alerts?|notifications?|triggers?|warnings?)${END})|`
    + String.raw`(?:(?:o|a|os|as)\s+)?(?:ultim[oa]s?|recentes?|anteriores?)(?=\s+(?:\d+\s+)?(?:alertas?|avisos?|notificac(?:ao|oes)|disparos?)${END})|`
    + String.raw`(?<=(?:alertas|avisos|notificacoes)\s)(?:recentes|anteriores|passad[oa]s)`),
  plain('ATTENTION', String.raw`(?:(?:currently|now|right now|do|does|really|still|may|might|atualmente|agora|ainda|que)\s+){0,6}(?:need|needs|needing|require|requires|requiring|want|wants|demand|demands|`
    + String.raw`deserve|deserves|call for|calls for|precis(?:a|am|ando)|exig(?:e|em|indo)|requer(?:em|endo)?|ped(?:e|em|indo)|merec(?:e|em)|`
    + String.raw`necessit(?:a|am))\s+(?:(?:my|your|some|any|immediate|urgent|d[ea]|da minha|minha|alguma|mais)\s+){0,6}(?:attention|action|atencao|acao|cuidado|algo|alguma coisa|mim|me|something|anything|`
    + String.raw`to be (?:looked at|fixed|handled|checked))`
    + String.raw`|(?:(?:my|sua|minha)\s+)?(?:attention|atencao)(?:\s+needed)?|(?:should\s+i|do\s+i\s+(?:need|have)\s+to)\s+(?:worry|be worried|be concerned)(?:\s+about)?|`
    + String.raw`(?:devo|preciso|tenho que)\s+me\s+preocupar(?:\s+com)?|(?:anything|something|algo|alguma coisa)\s+(?:wrong|errad[oa])(?:\s+(?:with|com))?|(?:any|some)\s+(?:problems?|issues?)\s+with|`
    + String.raw`(?:(?:is\s+there\s+)?(?:anything|something)|what)\s+(?:(?:i\s+)?(?:should|need\s+to|must)|should\s+i)\s+(?:look\s+at|check|fix|review)(?:\s+(?:in|on|with|about|first|now)){0,6}|`
    + String.raw`(?:do\s+i\s+(?:need|have)\s+to|should\s+i)\s+(?:do|check|look\s+at|fix)\s+(?:anything|something)(?:\s+(?:about|with|on|in))?|`
    + String.raw`(?:eu\s+)?(?:preciso|tenho\s+que|devo)\s+(?:fazer|resolver|ver|olhar|checar)\s+(?:algo|alguma\s+coisa)(?:\s+(?:com|sobre|n[ao]s?))?|`
    + String.raw`(?:(?:tem|ha)\s+)?(?:algo|alguma\s+coisa|o\s+que)\s+(?:que\s+)?(?:eu\s+)?(?:devo|preciso|deveria|tenho\s+que)\s+(?:olhar|ver|resolver|checar|verificar)(?:\s+(?:n[ao]s?|com|sobre|primeiro|agora)){0,6}|algum\s+problema\s+(?:com|n[ao]s?)`),
  // "Today" and "last week" are of what happened. After "if" they would set a period, and that is another thing.
  said(String.raw`(?:(?:for|over|in|during|from|since|desde|n[ao]s?|d[aeo]s?)\s+)?(?:(?:the\s+)?(?:last|past|this|ultim[oa]s?|n?es[st][ea])\s+(?:(\d{1,3})\s+)?(day|days|dias?|24 ?h(?:ours?|oras)?|week|weeks|semanas?|month|`
    + String.raw`months|mes(?:es)?)|(today|tonight|hoje)|(yesterday|ontem)|(?:semana|mes)\s+passad[oa])`, (m, { words }) => hasWord(words, 'IF') ? null : { k: 'DAYS', days: m[3] ? 1 : m[4] ? 2 : m[2] ? Number(m[1] ?? 1) * (/^(?:d|2)/.test(m[2]) ? 1 : /^[ws]/.test(m[2]) ? 7 : 30) : /semana/.test(m[0]) ? 7 : 30 }),

  // Managing.
  plain('PAUSE', String.raw`(?:turn|switch)(?:ing)?\s+off|paus(?:e|es|ing|a|ar|em)|(?:stop|quit)(?!\s+being)|suspend(?:a|e|er)?|mute|silence|disable|deactivate|halt|`
    + String.raw`par(?:e|em|ar)(?!\s+de\s+(?:estar|ficar))(?:\s+de)?|silenci(?:e|a|ar)|desativ(?:e|a|ar|em)|deslig(?:ue|a|ar|uem)|desabilit(?:e|a|ar)|interromp(?:a|e|er)|congel(?:e|a|ar)`),
  said(String.raw`put(?=\s[^.!?]*\son\s+hold)|(?:coloc(?:a|ar)|coloque|deix(?:e|a|ar)|bot(?:e|a|ar))(?=\s[^.!?]*\sem\s+(?:pausa|espera))`, { k: 'PAUSE' }),
  said('on hold|em (?:pausa|espera)', (_, { words }) => hasWord(words, 'PAUSE') ? 'FILL' : null),
  // "I don't want my Yield Guardian anymore".
  said(String.raw`(?:i\s+)?(?:do\s+not|don'?t|no\s+longer)\s+(?:want|need)(?=\s+(?:my|the|this|that)\s[^.!?]*(?:${WATCHED})(?:\s+any\s?more)?\s*(?:$|[.!]))|`
    + String.raw`(?:eu\s+)?nao\s+(?:quero|preciso)\s+mais(?:\s+d[eo])?(?=\s+(?:(?:o|a|os|as)\s+)?(?:(?:meus?|minhas?|esse|essa)\s+)?(?:${GUARDIAN}|alertas?)${END})`, { k: 'DELETE' }),
  said('any ?more', (_, { words }) => hasWord(words, 'DELETE') ? 'FILL' : null),
  said(String.raw`(?:turn|switch)(?=\s[^.!?]*\soff\s*(?:$|[.!?,]|again|please|now))`, { k: 'PAUSE' }),
  said(String.raw`(?:turn|switch)(?=\s[^.!?]*\sback\s+on(?:\s|$|[.!?,]))|(?:turn|switch)(?:ing)?\s+(?:it\s+|them\s+)?back\s+on|(?:turn|switch|start)(?=\s[^.!?]*\sagain)`, { k: 'RESUME' }),
  said(String.raw`(?:turn|switch)(?=\s[^.!?]*\son\s*(?:$|[.!?,]|please|now))`, { k: 'ENABLE' }),
  // "Not active", but "não ativa ele" asks not to turn it on. And "goes out of range again" says nothing more than that it goes.
  said(String.raw`(?:(?:are|is)\s+)?(?:not|aren'?t|isn'?t|nao)\s+(?:(?:esta|estao|currently)\s+)?(?:active|running|ativ[oa]s?|ligad[oa]s?)`, (m, { words }) => opening(words) && /^nao\s+ativa$/.test(m[0]) ? null : { k: 'PAUSED' }),
  said(String.raw`off|back on|on(?=\s*(?:$|[.!?]))|again|de novo|novamente|de volta|outra vez|back`, (m, { words }) => hasWord(words, 'PAUSE', 'RESUME', 'ENABLE') || hasWord(words, 'IF') && /^(?:again|de novo|novamente|outra vez)$/.test(m[0]) ? 'FILL' : hasWord(words, 'GUARD') && !hasWord(words, 'IF') && /^o(?:n|ff)$/.test(m[0]) ? { k: m[0] === 'on' ? 'ACTIVE' : 'PAUSED' } : null),
  // "Para" stops something only where a verb can stand and before what can be stopped; anywhere else it is "for" or "to".
  said(String.raw`para(?=\s+(?:de\s+(?:monitorar|acompanhar|vigiar|observar|me\s|avisar|notificar)|(?:(?:o|a|os|as|ess[ea]s?|meus?|minhas?|tod[oa]s?|tudo|com)\s+)+(?:${WATCHED})${END}))`, (_, { words, after }) => opening(words) || /^\s+de\s/.test(after) ? { k: 'PAUSE' } : 'FILL'),
  plain('RESUME', String.raw`resum(?:e|es|ing)|re-?activat(?:e|ing)|re-?enable|un-?paus(?:e|ing)|un-?mute|restart|`
    + String.raw`(?:lig(?:ue|a|ar)|ativ(?:e|a|ar))(?=\s[^.!?]*(?:de novo|novamente|de volta|outra vez))|retom(?:e|a|ar|em)|reativ(?:e|a|ar|em)|despaus(?:e|a|ar)|relig(?:ue|a|ar)`),
  plain('DELETE', String.raw`delet(?:e|es|ing|a|ar|em)|erase|get\s+rid\s+of|cancel(?:e|a|ar|em)?|archive|discard|apag(?:ue|a|ar|uem)|exclu(?:a|i|ir|am)|arquiv(?:e|a|ar)|elimin(?:e|a|ar|ate)|`
    + String.raw`descart(?:e|a|ar)|remov(?:e|ing|a|er|am)(?!\s+(?:(?:my|the|a|all|minha)\s+)?(?:liquidity|liquidez)(?!\s+(?:${WATCHED})))|`
    + String.raw`tir(?:e|a|ar)(?=\s+(?:(?:o|a|os|as|meus?|ess[ea]|tod[oa]s?)\s+)+(?:${WATCHED})${END})`),
  plain('PREPARE', String.raw`prepar(?:e|es|ed|ing|a|ar|em|ado|ada|ando|acao)(?:-me)?|(?:have|get|deix(?:e|a|ar))(?=\s[^.!?]*\s(?:ready|pront[oa])${END})|draft`),
  said('ready|pront[oa]', (_, { words }) => hasWord(words, 'PREPARE') ? 'FILL' : null),

  // What is prepared.
  recipe('ADD_COLLATERAL', String.raw`(?:add(?:ing)?|supply(?:ing)?|deposit(?:ing)?|post(?:ing)?|put|send|`
    + String.raw`top(?:ping)?[- ]?up)\s+(?:(?:some|more|extra|additional|my|the|of|up|with|a bit of)\s+){0,6}collateral|(?:more|extra|additional)\s+collateral|collateral\s+top[- ]?up|(?:an?\s+)?top[- ]?up|`
    + String.raw`top\s+(?:it|them)\s+up|(?:adicion\w+|deposit\w+|coloc\w+|coloque|reforc\w+|reforce|aument\w+)\s+(?:(?:mais|a|minha|um pouco de|o|de)\s+){0,6}(?:garantias?|colateral)|`
    + String.raw`mais\s+(?:garantia|colateral)|(?:um\s+)?(?:aporte|deposito|reforco)\s+(?:de|da|na)\s+(?:garantia|colateral)`, /./),
  recipe('EXIT', String.raw`(?:remov(?:e|ing|al\s+of)|withdraw(?:ing|al\s+of)?|pull(?:ing)?(?:\s+out)?|tak(?:e|ing)\s+out)\s+(?:(?:my|the|all|of|its)\s+){0,6}liquidity|`
    + String.raw`(?:clos(?:e|ing)|exit(?:ing)?|unwind(?:ing)?|leav(?:e|ing))(?:\s+(?:the|my|this|it|that|entire|whole)){0,3}(?:\s+(?:position|pool|lp))?|an?\s+exit|`
    + String.raw`(?:(?:uma?|a)\s+)?(?:sa(?:ir|ida)|fech(?:e|a|ar|amento)|encerr(?:e|a|ar|amento)|desfaz(?:er)?)(?:\s+(?:d?[aeo]s?|minha|essa|desta|dessa|toda)){0,6}(?:\s+(?:posicao|pool))?|`
    + String.raw`(?:retir(?:e|a|ar|ada)|remov(?:a|er|e)|remocao|tir(?:e|a|ar)|saque|sacar)\s+(?:(?:d?[aeo]|minha|toda|de)\s+){0,6}liquidez`, /./),
  recipe('REBALANCE', String.raw`(?:(?:a|an|the|uma?|o)\s+)?(?:re-?balanc(?:e|es|ing|ear|eie|eia|eamento)|re-?cent(?:er|re|ering|ring)|recentraliz\w+|re-?position(?:ing)?|reposicion\w+)`, /./),
  recipe('REBALANCE', String.raw`(?:(?:a|an|the|my|uma?|o)\s+)?(?:new|replacement|fresh|updated|nov[oa]|outr[oa])\s+(?:(?:liquidity|lp|pool|price)\s+)?(?:position|range|pool|lp|posicao|faixa|intervalo)(?:\s+de\s+(?:liquidez|preco))?`),
  recipe('COLLECT', String.raw`(?:collect(?:ing|ion)?|claim(?:ing)?|harvest(?:ing)?|(?:a\s+)?colet(?:e|a|ar)|resgat(?:e|a|ar)|recolh(?:a|e|er))(?:\s+(?:of|the|my|its|all|as|d[ae]s?|minhas|todas)){0,3}(?:\s+(?:fees|rewards|taxas|recompensas))?`, /./),
  recipe('REPAY', String.raw`(?:(?:an?|the|partial|um|uma)\s+){0,6}(?:repay(?:ment|ing)?|pay(?:ing)?\s+(?:back|down|off)|payment|`
    + String.raw`reduc(?:e|ing|tion\s+(?:of|in))\s+(?:(?:my|the|its)\s+)?(?:debt|loan|borrowing)(?:\s+exposure)?|debt\s+reduction|pag(?:ue|a|ar|amento)|quit(?:e|a|ar|acao)|amortiz\w+|reembols\w+|`
    + String.raw`reduz(?:a|ir|indo)?\s+(?:(?:a|minha)\s+)?(?:divida|exposicao)|reducao\s+d[ae]\s+divida)(?:\s+(?:(?:part|some|of|my|the|a|parte|d[aeo]|minha|meu|um pouco)\s+){0,6}(?:debt|loan|divida|emprestimo))?`, /./),
  recipe('MIGRATE', String.raw`(?:(?:an?|the|uma?|a)\s+)?(?:migrat(?:e|ing|ion)|mov(?:e|ing)|switch(?:ing)?|transfer(?:ring)?|migr(?:e|a|ar|acao)|mov(?:a|er|imentacao)|mudanca|transfer(?:ir|encia)|`
    + String.raw`transfira)(?:\s+(?:my|the|it|them|this|funds?|money|deposit|position|meu|minha|o|a|deposito|posicao|dinheiro|fundos)){0,3}(?:\s+(?:there|over|to it|para la|pra la|para ele))?`, /^migr/),
  recipe('CONVERT', String.raw`(?:(?:an?|the|uma?|a)\s+)?(?:conver(?:t|ting|sion)|swap(?:ping)?|sell(?:ing)?|exchange|convers(?:ao|oes)|convert(?:a|e|er)|troca(?:r)?|troque|`
    + String.raw`vend(?:a|e|er))(?:\s+(?:it|them|that|this|my|the|holdings?|coins?|ela|isso|o|a|minha|meu|tudo)){0,3}`, /^(?:convert|swap|sell|vend)/),
  recipe('SUPPLY', String.raw`(?:(?:to|an?|the|um|uma|o)\s+){0,6}(?:suppl(?:y|ying)|deposit(?:ing)?|lend(?:ing)?|invest(?:ing|ment)?|put(?:ting)?\s+(?:it|them)\s+to\s+work|deposit(?:e|a|ar|o)|`
    + String.raw`aplic(?:a|ar|acao)|aplique|invest(?:e|ir|imento)|fornec\w+|forneca)(?!\s+(?:markets?|rates?|opportunit\w+|positions?|protocols?|apys?|yields?|d?[eo]?\s?mercado))(?:\s+(?:it|them|that|this|`
    + String.raw`there|ele|ela|isso|la|nele))?`, /./),
  recipe('WITHDRAW', String.raw`(?:(?:an?|the|um|uma)\s+)?(?:withdraw(?:al|ing)?|sac(?:a|ar)|saque|retir(?:e|a|ar|ada))(?:\s+(?:it|them|my|the|deposit|o|meu|deposito|tudo|all)){0,3}`, /./),
  recipe('FIX', String.raw`(?:(?:an?|the|corrective|uma?|o|its)\s+){0,6}(?:fix|correction|corrective\s+(?:action|steps?)|workflow|solution|adjustment|next\s+steps?|response|correcao|ajuste|fluxo(?:\s+corretivo)?|solucao|proximos?\s+passos?|acao\s+corretiva)`),
  said(SLIPPAGE, m => { const bps = Number(percentToBps(m[1] ?? m[2]!) ?? NaN); return { k: 'SLIPPAGE', bps: Number.isInteger(bps) && bps >= 1 && bps <= 300 ? bps : null }; }),
  said(String.raw`(?:price\s+)?(?:range|width|wide|faixa|intervalo|largura)(?:\s+de\s+preco)?`, (_, { words }) => hasWord(words, 'RECIPE') ? 'FILL' : null),
  said('volt(?:ar|e|a)|retorn(?:ar|e|a)|returns?|recover(?:s|ed)?', (_, { words }) => hasWord(words, 'UNTIL') ? 'FILL' : null),
  // "More than $50 to collect", "rewards I can claim": what is waiting. And "to USDT", which says into what.
  said(String.raw`(?:(?:i|we)\s+)?(?:can\s+|could\s+|to\s+(?:be\s+)?)?(?:collect(?:ed)?|claim(?:ed)?)|`
    + String.raw`(?:a|para|pra|puder(?:em)?)\s+(?:coletar|resgatar|receber)`, (_, { words }) => hasWord(words, 'IF', 'WATCH') && !hasWord(words, 'RECIPE') ? { k: 'FIGURE', figure: 'FEES' } : null),
  said(String.raw`(?:to|into|for|para|pra|por|em)(?=\s+\$?(?:${SYMBOLS})${END})`, (_, { words }) => hasWord(words, 'RECIPE') ? { k: 'TO' } : null),
  plain('KEEP', String.raw`(?:keep(?:ing)?|leav(?:e|ing)|hold(?:ing)?\s+back|mant(?:er|endo|enha)|deix(?:e|a|ar|ando)|reserv(?:e|a|ar|ando))(?=\s+(?:(?:at least|always|pelo menos|sempre)\s+)?(?:us\$|\$)?\d)`),
  plain('EACHSIDE', String.raw`plus or minus|mais ou menos(?=\s+\d)|(?:(?:on|to|para|de)\s+)?(?:each|either|both|cada|os dois)\s+(?:sides?|way|ways|lado|lados)|above and below|acima e abaixo`),
  plain('SAMEWIDTH', String.raw`(?:(?:with|keep(?:ing)?|com|manter|mantendo)\s+)?(?:(?:the|a)\s+)?(?:same|current|mesma|atual)\s+(?:range\s+)?(?:width|range|largura|faixa)(?:\s+atual)?|(?:a\s+)?largura atual`),

  // How two things compare.
  compares('LTE', false, String.raw`at or (?:below|under)|igual ou (?:abaixo|menor)(?: d[eo]| (?:do )?que)?|(?:menor|abaixo) ou igual(?: a)?|less than or equal to`),
  compares('GTE', false, String.raw`at or (?:above|over)|igual ou (?:acima|maior)(?: d[eo]| (?:do )?que)?|(?:maior|acima) ou igual(?: a)?|greater than or equal to`),
  compares('LTE', true, 'no (?:more|higher|greater) than|at most|within|no maximo'), compares('GTE', true, 'no (?:less|lower|fewer) than|at least|a minimum of|pelo menos|no minimo|ao menos'),
  compares('LT', true, String.raw`(?:less|lower|smaller|fewer) than|a\s+menos\s+de|(?:menos|menor(?:es)?|inferior(?:es)?) (?:de|a|(?:do )?que)`),
  compares('GT', true, String.raw`(?:more|greater|higher|bigger|larger) than|(?:mais|maior(?:es)?|superior(?:es)?) (?:de|a|(?:do )?que)`),
  compares('LT', false, String.raw`(?:(?:go(?:es)?|gets?|moves?|dips?|sits?|breaks?|vai|va|ir)\s+)?(?:below|under(?:neath)?|beneath|abaixo(?: d[eoa]s?)?)`),
  compares('GT', false, String.raw`(?:(?:go(?:es)?|gets?|moves?|climbs?|sits?|breaks?|vai|va|ir)\s+)?(?:above|over|past|acima(?: d[eoa]s?)?)|exceed(?:s|ing)?|surpass(?:es|ing)?|tops|`
    + String.raw`pass(?:es)?(?=${NUMBER_NEXT})|(?:passa(?:r|rem|m)?|passe[m]?)(?: d[eoa]s?)?(?=${NUMBER_NEXT})|ultrapass\w+|super(?:a|ar|e|em|arem)|exced\w+`),
  plain('NOT', String.raw`(?:(?:do|does|did|is|are|was|were|will|has|have)\s+)?not|never|(?:is|are|does|do|did|has|have|was|were|will)n'?t|no\s+longer|nao|nunca|`
    + String.raw`(?:deix(?:a|ar|e|ou|arem)|par(?:a|ar|ou))\s+de\s+(?:estar|ficar)|stop(?:s|ped)?\s+being`),
  // The second "se" of a clause belongs to its verb ("se o USDC se desviar") and sets no condition of its own.
  said(String.raw`if and when|if|when(?:ever)?|as soon as|once|in case|the moment|(?:every|each|any)\s+time|provided(?:\s+that)?|se|quando|assim que|caso|sempre que|(?:toda|cada)\s+vez\s+que|`
    + String.raw`no\s+momento\s+em\s+que|logo\s+que`, (m, { words }) => { const last = words.findLastIndex(w => w.k === 'IF'); return m[0] === 'se' && last >= 0 && !words.slice(last).some(w => JOINS.has(w.k) || w.k === 'TELL' || w.k === 'PREPARE' || w.k === 'RECIPE') ? 'FILL' : { k: 'IF' }; }),
  plain('UNTIL', String.raw`until|till|so\s+that|so(?=\s+(?:my|the|its|it)\s)|(?:to|and)\s+(?:bring|get|raise|lower|restore|take|put)(?=\s+(?:my|the|its|it|me)\s)|`
    + String.raw`(?:para|pra)\s+(?:trazer|levar|baixar|subir|voltar|deixar)(?:-?\s?(?:el[ea]|l[oa]))?(?=\s)|(?:up|back)\s+to(?=\s+(?:(?:a|an|the)\s+)?(?:health|hf|ltv|\d))|ate(?:\s+que)?|para\s+que|`
    + String.raw`para(?=\s+(?:o|a|meu|minha)\s+(?:fator|ltv|saude))|de\s+volta\s+(?:a|para)`),

  // Figures.
  figure('HEALTH', 'health factors?|health|hf|(?:fator(?:es)?|indice) de saude|saude'), figure('LTV', 'ltv|loan[- ]to[- ]value(?: ratio)?'),
  figure('BORROW_RATE', String.raw`(?:borrow(?:ing)?|loan|debt)(?:'s)?\s+(?:interest\s+)?(?:rates?|apys?|aprs?|costs?|interest)|`
    + String.raw`(?:interest(?:\s+rates?)?|rates?|costs?|apys?|aprs?)\s+(?:on|of|for|i pay on|i am paying on|i'm paying on)\s+(?:(?:my|the|this|all|any|of|our|aave|kamino|jupiter)\s+){0,6}(?:loans?|debts?|`
    + String.raw`borrow(?:ing|ed)?s?)(?:\s+positions?)?|(?:taxas?(?:\s+de\s+juros)?|juros|custos?|apy)\s+(?:d[aeo]s?|n[ao]s?|que\s+pago\s+n[ao]s?)\s+(?:(?:meus?|minhas?|nossos?|a|o)\s+){0,6}(?:emprestimos?|dividas?)`),
  figure('SUPPLY_RATE', String.raw`(?:supply|deposit|lending)\s+(?:interest\s+)?(?:rates?|apys?|aprs?|yields?)|`
    + String.raw`(?:interest(?:\s+rates?)?|rates?|apys?|aprs?|yields?)\s+(?:on|of|for|from)\s+(?:(?:my|the|this|all|any|of|our|aave|kamino|jupiter)\s+){0,6}(?:deposits?|supply|suppl(?:y|ied)\s+positions?)|`
    + String.raw`(?:taxas?(?:\s+de\s+juros)?|juros|rendimentos?|apys?|rentabilidade)\s+(?:d[aeo]s?|n[ao]s?)\s+(?:(?:meus?|minhas?|nossos?)\s+){0,6}(?:depositos?|aplicac(?:ao|oes)|investimentos?)`),
  figure('APY_BASE', '(?:base|organic) (?:apys?|yields?|rates?)|(?:apys?|yields?) (?:without|excluding|before) (?:the )?(?:rewards?|incentives?)|apy base|'
    + '(?:apy|rendimento) sem (?:as |os |contar as )?(?:recompensas?|incentivos?)'),
  figure('APY_REWARD', '(?:rewards?|incentives?) (?:apys?|yields?|rates?)|(?:apys?|yields?) from (?:the )?(?:rewards?|incentives?)|apy d[eao]s? (?:recompensas?|incentivos?)'),
  figure('LOSS', 'impermanent loss|il|perda impermanente|divergence loss'),
  figure('FEES', String.raw`(?:(?:uncollected|collectable|collectible|unclaimed|claimable|pending|accrued|accumulated|earned|lp|trading|swap|pool)\s+)+fees|`
    + String.raw`fees\s+(?:to\s+(?:collect|claim|be collected)|owed|earned|accrued|accumulated|available|waiting|ready\s+to\s+(?:be\s+)?(?:collect(?:ed)?|claim(?:ed)?))|`
    + String.raw`taxas\s+(?:(?:a|para|pra)\s+(?:coletar|receber|resgatar)|acumuladas|nao\s+coletadas|pendentes|coletaveis|ganhas|disponiveis)`),
  said('fees|taxas', (m, { after }) => m[0] === 'taxas' && /^\s+de\s/.test(after) ? null : { k: 'FIGURE', figure: 'FEES', plain: true }),
  figure('MARKET_LIQUIDITY', String.raw`(?:available|market|borrowable|withdrawable)\s+liquidity|`
    + String.raw`liquidity\s+(?:available|left|(?:in|of|on)\s+(?:(?:my|the|this|its)\s+){0,6}(?:market|aave|kamino|jupiter)(?=\s))|liquidez\s+(?:disponive(?:l|is)|d[oe]\s+(?:meu\s+)?mercado|restante|livre)`),
  figure('TVL', 'tvl|total value locked|valor total (?:bloqueado|travado|depositado)'), figure('EXPOSURE', 'exposure(?: to| in)?|exposicao(?: (?:a|ao|em|total))?'),
  figure('COLLATERAL', 'collaterals?(?: (?:value|balance|amount))?|garantias?|colateral|colaterais|(?:valor|saldo) d[ao] (?:minha )?(?:garantia|colateral)'),
  figure('DEBT', '(?:outstanding |total )?debts?(?: (?:value|balance|amount|size))?|dividas?(?: (?:total|em aberto))?|saldo devedor|(?:what|how much) i owe|o que (?:eu )?devo'),
  // "Yield Guardian", "Guardian de rendimento": a kind. "My yield drops": a rate.
  kind('YIELD', String.raw`(?:yields?|apys?|rates?)(?=\s+(?:${WATCHED})${END})`),
  said('yields?|apys?|aprs?|rendimentos?|rentabilidade|returns?', (m, { words }) => lastKind(words) === 'GUARD' ? { k: 'KIND', type: 'YIELD', many: plural(m[0]) } : { k: 'FIGURE', figure: 'APY' }),
  figure('RATE', String.raw`interest(?:\s+rates?)?|rates?|taxa(?:s(?=\s+de\s+juros))?(?:\s+de\s+juros)?|juros`),
  figure('VALUE', String.raw`(?:(?:position|total|dollar|usd)\s+)?(?:value|size)|valor(?:es)?(?!\s+(?:de|do)\s+(?:alerta|gatilho))|tamanho`), plain('WORTH', 'worth|val(?:e|er|em|erem|endo|ha)'),

  // What is watched.
  kind('STABLECOIN', 'stable ?coins?|stables?|(?:moedas?|criptos?) estave(?:l|is)'),
  kind('IDLE', String.raw`(?:idle|uninvested|unused|undeployed)\s+(?:balances?|funds?|capital|cash|money|assets?|tokens?|coins?|crypto)|idle(?=\s+(?:${WATCHED})${END})|`
    + String.raw`(?:saldos?|dinheiro|capital|fundos?|ativos?|tokens?|moedas?|grana|criptos?)\s+(?:(?:que\s+)?(?:esta|estao)\s+)?(?:parad[oa]s?|ocios[oa]s?|sem\s+(?:uso|render))`),
  kind('REWARDS', '(?:(?:unclaimed|claimable|pending|accrued|liquidity|lending|protocol) ){0,4}(?:rewards?|incentives?)|recompensas?(?: (?:a|para) (?:resgatar|receber))?|incentivos?'),
  kind('YIELD', String.raw`(?:supply|supplied|deposit|earning)\s+(?:positions?|assets?|balances?)|deposits?|depositos?|posic(?:ao|oes)\s+de\s+deposito|aplicac(?:ao|oes)`, { deposit: true }),
  plain('MARKET', String.raw`(?:(?:lending|money|supported|yield|supply)\s+){0,6}(?:markets?|opportunit(?:y|ies)|protocols?|platforms?|vaults?|venues?)|`
    + String.raw`(?:mercados?|oportunidades?|opc(?:ao|oes)|protocolos?|plataformas?|cofres?)(?:\s+(?:suportad[oa]s?|disponive(?:l|is)|de\s+(?:emprestimos?|rendimentos?|depositos?|lending|credito)|compative(?:l|is))){0,3}|options?|places?`),
  kind('LENDING', String.raw`(?:(?:lending|borrowing|borrow|loan|debt|leveraged)\s*(?:(?:and|\/|&)\s*)?)+positions?|loans?|lending(?:\s+and\s+borrowing)?|borrow(?:ings?|s|ed)?|`
    + String.raw`posic(?:ao|oes)\s+(?:de\s+(?:emprestimos?|lending|credito|divida)|alavancad[oa]s?)|emprestimos?`),
  kind('LIQUIDITY', String.raw`(?:(?:concentrated\s+)?(?:liquidity|lp)\s+(?:pool\s+)?)positions?|(?:liquidity|lp)\s+pools?|pools?(?:\s+positions?|\s+de\s+liquidez)?|lps?|`
    + String.raw`posic(?:ao|oes)\s+(?:de\s+(?:liquidez|pool|lp)|em\s+pools?)|piscinas?`),
  kind('LIQUIDITY', 'liquidity|liquidez', { bare: true }),
  plain('DEFI', '(?:de-?fi)(?: positions?| portfolio)?|posicoes (?:em |de )?de-?fi'), said('positions?|posic(?:ao|oes)', m => ({ k: 'POSITION', many: plural(m[0]) })),
  said('wallets?|carteiras?|accounts?|contas?', (m, { before }) => ({ k: 'WALLET', many: plural(m[0]) || /(?:every|each|cada)\s+(?:\S+\s+){0,3}$/.test(before) })), plain('PORTFOLIO', 'portfolios?|holdings|patrimonio'),

  // Where. "Base APY" is a rate and was read above.
  plain('EVERYWHERE', '(?:on|in|across|em) (?:any|every|all|other|another|qualquer|todas as|outras?) (?:supported |other )?(?:networks?|chains?|redes?)|anywhere|em qualquer lugar'),
  said(String.raw`(aave(?:\s?v3)?(?!\s?v\d))|(kamino(?:\s+lend(?:ing)?)?|klend)|(jupiter(?:\s+lend(?:ing)?)?(?:\s+earn)?|jup\s+lend|jlend)|(uniswap(?:\s?v3)?(?!\s?v\d)|uni\s?v3)|`
    + String.raw`(orca(?:\s+whirlpools?)?|whirlpools?)|(raydium(?:\s+clmm)?)|(meteora(?:\s+dlmm)?|dlmm)`, m => ({ k: 'PROTOCOL', name: m[1] ? 'Aave V3' : m[2] ? 'Kamino Lend' : m[3] ? 'Jupiter Lend' : m[4] ? 'Uniswap V3' : m[5] ? 'Orca Whirlpools' : m[6] ? 'Raydium CLMM' : 'Meteora DLMM' })),
  ...(['Morpho', 'Compound', 'Pendle', 'GMX', 'Curve', 'Balancer', 'Aerodrome', 'Euler', 'Hyperliquid', 'Drift', 'Marginfi', 'Lido', 'Spark', 'Jito', 'Marinade', 'Ethena', 'PancakeSwap', 'SushiSwap', 'Solend', 'Moonwell', 'Fluid', 'Yearn', 'Venus'] as const).map(name => said(name.toLowerCase().replace('swap', ' ?swap'), { k: 'UNREAD', unread: { kind: 'PROTOCOL', name } })),
  said(String.raw`(uniswap)\s?v[24]|aave\s?v[24]`, m => ({ k: 'UNREAD', unread: { kind: 'PROTOCOL', name: m[1] ? 'Uniswap V4' : 'Aave V4' } })),
  ...([['Polygon', 'polygon|matic'], ['Optimism', 'optimism|op mainnet'], ['BNB Chain', 'bnb(?: chain)?|bsc'], ['Avalanche', 'avalanche|avax'], ['Sui', 'sui'], ['Tron', 'tron'], ['zkSync', 'zksync'], ['Aptos', 'aptos'], ['Linea', 'linea'],
    ['Scroll', 'scroll'], ['Blast', 'blast'], ['Mantle', 'mantle'], ['Berachain', 'berachain'], ['HyperEVM', 'hyperevm'], ['Celo', 'celo'], ['Gnosis', 'gnosis'],
  ['Sepolia', '(?:base |ethereum |arbitrum )?sepolia'], ['Solana Devnet', '(?:solana )?devnet'], ['Bitcoin', '(?:on |na |rede )bitcoin|bitcoin network']] as const).map(([name, words]) => said(words,
  { k: 'UNREAD', unread: { kind: 'NETWORK', name } })),
  said('(ethereum(?: mainnet| network)?)|(base(?: mainnet| network| chain)?)|(arbitrum(?: one)?)|(robinhood(?: chain)?)|(solana(?: network| mainnet)?)|'
    + '(evms?)', m => ({ k: 'NETWORK', networks: m[1] ? ['ethereum'] : m[2] ? ['base'] : m[3] ? ['arbitrum-one'] : m[4] ? ['robinhood'] : m[5] ? ['solana'] : ['ethereum', 'base', 'arbitrum-one', 'robinhood'] })),
  said(String.raw`\$?(${SYMBOLS})`, m => assetNamed([m[1]!])),

  // Another market that pays more, and money that waits for one.
  plain('BETTER', String.raw`(?:better|higher|melhor(?:es)?|maior(?:es)?)(?=\s+(?:rates?|yields?|apys?|options?|markets?|opportunit|return|place|taxas?|rendimentos?|mercados?|oportunidades?|opc|lugar)|\s+(?:elsewhere|somewhere|em outro|for|para|pra|pros?|than|(?:do\s+)?que)${END}|\s*(?:$|[.,!?]))`),
  plain('OTHER', String.raw`(?:any\s+)?(?:an)?other|others|different|alternative|elsewhere|somewhere(?:\s+else)?|anywhere\s+else|(?:em\s+)?(?:algum\s+)?outr[oa]s?(?:\s+lugar(?:es)?)?`),
  plain('PAYS', String.raw`(?:start(?:s|ing)?\s+)?(?:offer(?:s|ing|ed)?|pay(?:s|ing)?|giv(?:es?|ing)|yield(?:s|ing)|earn(?:s|ing)?|return(?:s|ing))|ganh(?:ar|e|o)|pag(?:a|ar|ue|am|uem|ando|arem)|`
    + String.raw`oferec(?:e|er|a|am|em|endo|erem)|rend(?:e|er|em|a|am|endo|erem)|d(?:er|ao|erem)(?=\s+(?:mais|pelo|ao|\d))`),
  said(String.raw`de(?=\s+(?:mais|pelo|ao|\d))`, (_, { raw }) => /ê/i.test(raw) ? { k: 'PAYS' } : 'FILL'),
  plain('MORE', 'more|higher|better|extra|(?:a )?mais|superior(?:es)?|melhor|additional|maior'),
  plain('AVAILABLE', String.raw`available|spare|unused|uninvested|idle|sitting(?:\s+(?:idle|around|there))?|doing\s+nothing|not\s+(?:earning|invested|working|deployed)(?:\s+anything)?|`
    + String.raw`disponive(?:l|is)|livres?|sobrando|parad[oa]s?|ocios[oa]s?|sem\s+(?:render|uso)`),

  // "When I can earn more", "quando eu puder ganhar mais", "if it trades 1% away", "make it wait two hours": the words around say all of it.
  said('can(?= (?:earn|get|make|receive))|trad(?:e|es|ing)|negoci(?:ar|ada|ado)|puder(?:em)?|consegu(?:ir|irem)', (_, { words }) => hasWord(words, 'IF') ? 'FILL' : null),
  said('than', (_, { words }) => hasWord(words, 'BETTER', 'MORE') ? 'FILL' : null), said('(?:shows?|comes?|pops?|turns?|opens?) up|comes? along|becomes? available', (_, { words }) => hasWord(words, 'IF') ? 'FILL' : null),
  said('waits?|wait for|esper(?:e|a|ar)|aguard(?:e|a|ar)', (_, { words }) => hasWord(words, 'MAKE', 'EDIT') ? 'FILL' : null),

  // "Recovers above 2", "is back below 70%", "voltar a ficar acima de 2": the word that follows says which way.
  said(String.raw`(?:(?:(?:gets?|goes|go|comes?|moves?|bounces?|climbs?|falls?|drops?)\s+)?back|recovers?|returns?|(?:se\s+)?(?:recuper(?:a|ar|e)|volt(?:a|ar|e)|retorn(?:a|ar|e))(?:\s+a\s+(?:ficar|estar))?)`
    + String.raw`(?=\s+(?:(above|over|acima)|below|under|abaixo)\s)`, m => ({ k: 'MOVE', way: m[1] ? 'UP' : 'DOWN', to: false })),
  // Movement. The bare verb opens a change to a Guardian ("raise it to 2"); after "if" it is what the figure does.
  said(String.raw`(falls?|falling|fell|fallen|drops?|dropp(?:ed|ing)|declines?|declining|decreas(?:e|es|ed|ing)|go(?:es)?\s+down|dips?|sinks?|slides?|shrinks?|lowers?|reduc(?:e|es)|crash(?:es)?|loses?|`
    + String.raw`losing|ca[ii]|cair|cairem|caia|caiam|caiu|caindo|desc(?:e|er|em|erem)|desca|diminu(?:a|i|ir|am|em|irem|iu)|recu(?:a|ar|e)|baix(?:a|ar|e|em|arem)|reduz(?:a|ir)?|encolh\w+|perd(?:e|er|a))|`
    + String.raw`(rises?|rising|rose|risen|increas(?:e|es|ed|ing)|go(?:es)?\s+up|climbs?|jumps?|grows?|growing|gains?|raises?|spikes?|bumps?(?:\s+up)?|sob(?:e|em)|subir|subirem|suba|subam|subiu|subindo|`
    + String.raw`aument(?:e|a|ar|em|arem|ou)|cresc\w+|cresca)|(changes?|changing|moves?|moving|var(?:y|ies)|shifts?|mud(?:a|ar|e|em|arem|ou)|vari(?:a|ar|e|em|arem)|oscil(?:a|ar|e))`, (m, { words, after }) => {
    const way = m[1] ? 'DOWN' as const : m[2] ? 'UP' as const : 'BOTH' as const;
    return !hasWord(words, 'IF', 'FIGURE', 'KIND', 'WATCH') && IMPERATIVE.test(m[0]) ? { k: 'EDIT', ...way === 'BOTH' ? {} : { up: way === 'UP' } } : { k: 'MOVE', way, to: new RegExp(String.raw`^\s+(?:back\s+)?(?:to|para|pra|ate|a)(?:\s+(?:less|more|below|above|under|over|menos|mais|abaixo|acima)\s|${NUMBER_NEXT})`, 'u').test(after) }; }),
  plain('REACH', String.raw`reach(?:es)?|hits?|touch(?:es)?|gets?\s+to|cross(?:es)?|equals?|ating\w+|cheg(?:a|ar|ue|uem|arem)(?:\s+(?:a|ao|em))?|bat(?:e|er|a)(?:\s+em)?|alcanc\w+|cruz(?:a|ar|e)`),

  // The rest of managing.
  said(String.raw`edit(?:e|a|ar)?|update|modify|adjust|tweak|alter(?:e|a|ar)?|ajust(?:e|a|ar)|atualiz(?:e|a|ar)|modifi(?:que|ca|car)|troc(?:a|ar)|troque|pass(?:e|a|ar)|switch`, { k: 'EDIT' }),
  plain('MAKE', String.raw`make|set(?!\s?up)|put|coloc(?:a|ar)|coloque|bot(?:a|e|ar)|poe|ponha|deix(?:a|e|ar)`),
  plain('MAKE', String.raw`(?:fac(?:a|am)|faz(?:er)?)(?=\s+(?:com\s+que\s+)?(?:(?:o|a|os|as|esses?|estes?)(?:\s+(?:meus?|minhas?))?|meus?|minhas?)\s+(?:${WATCHED})${END})`),
  plain('CREATE', String.raw`creat(?:e|ing)|set(?:ting)?\s?-?up|add(?:ing)?|build|launch|configure|give\s+me(?=\s+(?:an?|another)\s)|cri(?:e|a|ar|em)|mont(?:e|a|ar)|adicion(?:e|a|ar)|`
    + String.raw`configur(?:e|a|ar)|fac(?:a|am)|faz(?:er)?|abr(?:a|ir)(?=\s+um)|(?:ter|have)(?=\s+(?:uma?|an?)\s+(?:\w+\s+){0,3}${GUARDIAN})`),
  plain('ENABLE', String.raw`activate|enable|(?:turn|switch)(?:ing)?\s+on|start|begin|ativ(?:e|ar|em)|habilit(?:e|a|ar)|lig(?:ue|ar)|inici(?:e|a|ar)|comec(?:e|a|ar)`),
  said('ativa|liga', (_, { words }) => opening(words) || lastKind(words) === 'AND' ? { k: 'ENABLE' } : { k: 'ACTIVE' }),
  plain('WANT', String.raw`i(?:'d|\s+would)?\s+(?:want|like|need|love)(?:\s+you)?(?:\s+to)?|wanna|quero(?:\s+que(?:\s+(?:voce|vc|a flofi|o flofi))?)?|queria(?:\s+que(?:\s+voce)?)?|`
    + String.raw`gostaria(?:\s+(?:de|que(?:\s+voce)?))?|preciso(?:\s+(?:de|que(?:\s+voce)?))?`),
  plain('SHOW', String.raw`show(?:\s+me)?|list(?:e|a|ar|ing)?|see|view|display|review|manage|check(?:\s+on)?|(?:me\s+)?mostr(?:e|a|ar)(?:-me)?|(?:me\s+)?list(?:e|a|ar)|ver|vejo|veja|exib(?:a|e|ir)|`
    + String.raw`confer(?:e|ir)|confira|consult(?:e|a|ar)|revis(?:e|a|ar)|gerenci(?:e|a|ar)|(?:me\s+)?tra(?:z|ga|zer)|give\s+me(?=\s+(?:the|my|all))`),
  said('open|abr(?:e|a|ir)', (_, { words }) => opening(words) ? { k: 'SHOW' } : 'FILL'),
  plain('STATUS', String.raw`status|state|details?|detalhes?|situacao|andamento|doing|working|fazendo|funcionando|how(?:'s|\s+is|\s+are)|`
    + String.raw`como(?:\s+(?:esta|estao|vai|vao|anda|andam|ficou|ta)|(?=\s+(?:\S+\s+){1,6}(?:esta|estao|vai|vao|anda|andam|ta)${END}))|explain|explica(?:r)?|explique|describe|descrev(?:e|a|er)`),
  plain('AND', '(?:what|how) about|que tal|e quanto [ao]s?'),
  plain('ASK', String.raw`what(?:'s|\s+is|\s+are|\s+do|\s+does)?|which(?:\s+of)?|how\s+many|(?:do\s+(?:i|we)(?:\s+(?:currently|already|still))?\s+have|have\s+i\s+got)(?=\s+(?:an?|any|some)\s)|`
    + String.raw`quais(?:\s+(?:sao|d[eo]s))?|qual(?:\s+(?:e|d[eo]s))?|quant[oa]s|o\s+que`),
  said('is|are|do|does|(?:(?:eu )?(?:ja )?tenho|tem|ha|existem?|temos)(?=\\s+(?:algum|algun|guard|quant|uma?\\s))', (m, { words }) => opening(words) ? { k: 'ASK' } : /tenho|temos/.test(m[0]) ? null : 'FILL'),
  said('tem', 'FILL'),
  plain('LEVEL', String.raw`thresholds?|limits?|triggers?(?:\s+(?:value|point|level))?|target|level|condition|setting|limite|limiar|nivel|gatilho|condicao|meta|valor\s+(?:de|do)\s+(?:alerta|gatilho)`),
  said('alerts?|alertas?|avisos?|notifications?|notificac(?:ao|oes)|alarms?|alarmes?|warnings?', m => ({ k: 'ALERTS', many: plural(m[0]) })),
  plain('ACTIVE', 'active|running|live|enabled|ativ[oa]s?|ligad[oa]s?|rodando|em execucao'), plain('PAUSED', String.raw`paused|inactive|disabled|stopped|suspended|pausad[oa]s?|inativ[oa]s?|desativad[oa]s?|desligad[oa]s?|suspens[oa]s?`),

  // Pointing at what was shown.
  said(String.raw`(?:(?:the|o|a|d?[oa])\s+)?(?:(?:number|numero|no\.|n[ºo°]\.?|#)\s*(\d{1,2})|(\d{1,2})(?:st|nd|rd|th|º|ª|o|a)|(first|primeir[oa])|(second|segund[oa])|(third|terceir[oa])|(fourth|quart[oa])|`
    + String.raw`(fifth|quint[oa])|(sixth|sext[oa])|(seventh|setim[oa])|(eighth|oitav[oa])|(ninth|non[oa])|`
    + String.raw`(tenth|decim[oa]))(?!-feira)(?:\s+one)?`, (m, { words, before }) => /^(?:segunda|quarta|quinta|sexta)$/.test(m[0]) && hasWord(words, 'EDIT') && /(?:para|pra)\s+$/.test(before) ? null : ({ k: 'ORD', place: m[1] || m[2] ? Number(m[1] ?? m[2]) : m.slice(3).findIndex(Boolean) + 1 })),
  plain('LAST', String.raw`(?:(?:the|o|a)\s+)?(?:last|ultim[oa])(?:\s+one)?`),
  plain('THEM', String.raw`(?:all\s+(?:of\s+)?)?(?:them|those|these|they)(?:\s+all)?|(?:tod[oa]s\s+)?(?:el[ea]s|ess[ea]s|aquel[ea]s|del[ea]s|ness[ea]s|dess[ea]s)|os\s+(?:dois|tres)|as\s+(?:duas|tres)`),
  said(String.raw`(?:it|its|this|that)(?:\s+one)?|el[ea]|del[ea]|nel[ea]|isso|isto|ess[ea]|est[ea]|dess[ea]|dest[ea]|disso|aquel[ea]|`
    + String.raw`[oa]\s+mesm[oa]`, (m, { words }) => /^esta$/.test(m[0]) || /^that$/.test(m[0]) && ['GUARD', 'ALERTS', 'WATCH'].includes(lastKind(words) ?? '') || /^(?:it|its|that|ele|ela|dele|dela)$/.test(m[0]) && hasWord(words, 'IF') ? 'FILL' : { k: 'THIS' }),
  plain('ONE', 'ones?'),
  plain('ALL', String.raw`all(?:\s+of)?|every(?:thing)?|each(?:\s+of)?|any(?:\s+of)?|both(?:\s+of)?|entire|whole|tod[oa]s?|tudo|cada|qualquer(?:\s+uma?)?|quaisquer|ambos|ambas|alguma?`),
  plain('OWN', String.raw`my|mine|our|ours|meus?|minhas?|nossos?|nossas?|(?:(?:that|which)\s+)?(?:i|we)(?:'ve|\s+have)?(?:\s+(?:currently|already|still))?\s+(?:own|have|hold|got|holding)|`
    + String.raw`(?:that\s+)?i(?:'m|\s+am)\s+holding|(?:que\s+)?(?:eu\s+)?(?:tenh[oa]|tiver|possu(?:o|a|ir))`),
  plain('ONLY', 'only|just|so|somente|apenas|simply'),

  // Joins. A Portuguese "é" is a verb, and "e" is not.
  said('or|ou', { k: 'OR' }), said(String.raw`and(?:\s+(?:also|then))?|as well as|plus|but|mas|porem|e(?:\s+(?:tambem|entao|depois|ai))?`, (_, { raw }) => raw.toLowerCase() === 'é' ? 'FILL' : { k: 'AND' }),
  said(String.raw`(?:to|para|pra|em|at)(?=\s+(?:(?:be|ser|ficar)\s+)?(?:below|above|under|over|at least|acima|abaixo|pelo menos)${END}|${NUMBER_NEXT})`, (m, { words }) => m[0] === 'em' && words.some(w => w.k === 'MOVE' || w.k === 'EDIT' && w.up !== undefined) ? { k: 'BY' } : { k: 'TO' }),
  plain('BY', String.raw`by|em(?=\s+(?:mais|pelo|ao|no)\s)`),
  // "A 10% da liquidação", "faltar menos de 5% para a borda". And "the price" of a range is the pool's own.
  plain('AWAY', String.raw`away|distante|distance|distancia|longe|falt(?:a|ar|am|arem|e|em)|a(?=\s+\d[\d.,]*\s*%\s+d[aeo]s?\s)`),
  said(String.raw`(?:pool\s+)?(?:price|preco)(?=\s(?:leaves?|exits?|sair|saia|sai)\s|\s[^.!?;]*\s(?:range|edge|bounds?|boundary|faixa|intervalo|bordas?)${END})`, 'FILL'),
  said('nada|nothing', (_, { words }) => hasWord(words, 'NOT') ? 'FILL' : null), said('either(?! (?:side|way))', (_, { words }) => hasWord(words, 'IF') ? 'FILL' : null),
  said('another|new|an?|uma?|nov[oa]s?', (m, { language }) => m[0] === 'a' && language === 'PT' ? 'FILL' : { k: 'INDEF' })];
function assetNamed(names: readonly string[]): Kind {
  const symbols = names.map(canonicalSymbol), all = (list: string) => symbols.every(symbol => new RegExp(`^(?:${list})$`, 'i').test(symbol));
  return { k: 'ASSET', symbols, dollar: all(DOLLARS), foreign: all(FOREIGN) };
}
/** Words any sentence has, and that change nothing of what is asked here. */
const FILLERS: ReadonlySet<string> = new Set(("the of in on at for to from with as is are am be been being was were will would has have had having get gets got getting go goes going come comes becomes become do does did i you we me us your that which there here now currently please pls plz thanks thank hey hi hello ok okay so then too well really "
  + "actually still already right kindly lets agent agents flofi up into onto about moment immediately instantly asap against contra continuously constantly regularly around supported eligible anything something yes yeah sure also including include mode s d i'm i'd it's that's there's they're we're you're here's "
  + 'o a os as um uma uns umas de do da dos das em no na nos nas num numa ao aos para pra pro por pelo pela pelos pelas com que e estao esta estou estiver estiverem esteja estejam for forem ser seja sejam sao foi ficar fique fica ficam ficarem fiquem ficando houver haver ha eu voce voces vc vcs mim te se seu sua ai la agora ja ainda atualmente '
  + 'tambem entao favor obrigado obrigada oi ola opa ei pf pfv valeu beleza certo sobre agente agentes logo imediatamente continuamente constantemente suportado suportada suportados suportadas momento sim ta tao foram era eram algo haja existir aparecer surgir aparecem appear appears exist exists sempre always incluindo abertas abertos aberta aberto modo').split(' '));
/** Ways of asking somebody to do it, which leave the request as it is. */
const POLITE = sticky(String.raw`${START}(?:(?:can|could|would|will)\s+you|(?:(?:voce|vc)\s+)?(?:pode|poderia|consegue)(?!\s+(?:se|ser))|por favor|let'?s|go ahead and|para mim|pra mim|for me|`
    + String.raw`(?:on|by|via|through|in|no|pelo|por)\s+telegram|24\s?\/\s?7|the whole time|all the time|o tempo todo|at all times)${END}`);
/** Asks how something works, or whether it should be done: an explanation or an advice, never a request. */
const ABOUT = sticky(String.raw`${START}(?:how\s+(?:do|can|could|should|would|to|does|did)|(?:can|could|may|should|shall|would)\s+(?:i|we)(?!\s+(?:worry|be))|`
    + String.raw`como\s+(?:e\s+que\s+)?(?:eu\s+)?(?:faco|faz|fazer|crio|criar|configuro|configurar|funciona\w*|posso|pauso|pausar|edito|apago|uso|usar)|posso|devo(?!\s+me\s+preocupar)|deveria|vale a pena|`
    + String.raw`why|por ?que|para que serve)${END}`);
/** "Should I worry about", "should I check anything": what needs the person, which is not advice. */
const ASKS_TO_LOOK = sticky(String.raw`${START}(?:should\s+i\s+(?:worry|be\s+(?:worried|concerned)|(?:do|check|look\s+at|fix)\s+(?:anything|something))|devo\s+(?:me\s+preocupar|(?:fazer|resolver|olhar|ver|checar|verificar)\s+(?:algo|alguma\s+coisa)))${END}`);
const TICKER = sticky(String.raw`${START}\$?((?=[^\s]*[A-Z][^\s]*[A-Z])[A-Za-z][A-Za-z0-9]{1,11})${END}`), PAIR = sticky(String.raw`${START}\$?([A-Za-z][A-Za-z0-9]{1,9}(?:\.e)?)\s?([/–-])\s?\$?([A-Za-z][A-Za-z0-9]{1,9}(?:\.e)?)${END}`), KNOWN = new RegExp(`^(?:${SYMBOLS})$`, 'i'), TICKER_LIKE = /^[A-Z][A-Z0-9]+$|[a-z][A-Z]{2,}/;
const ANY = sticky(String.raw`[\p{L}\p{N}][\p{L}\p{N}'.%/+-]*|[^\s\p{L}\p{N}]`), ADDRESS = sticky(String.raw`(?<![A-Za-z0-9])(?:0x[0-9a-fA-F]{6,}|[1-9A-HJ-NP-Za-km-z]{32,44})(?![A-Za-z0-9])`), LETTER = /[\p{L}\p{N}]/u;
const SLIPS = sticky(`${START}(?:${SLIPPAGE})${END}`);
/** "Guardain", "gaurdian", "guardiam". Real words that close are not it. */
const NOT_GUARDIANS: ReadonlySet<string> = new Set(['guarding', 'guarded', 'guardado', 'guardados', 'guardada', 'guardadas', 'guardando', 'gardian']);
const mistyped = (word: string): boolean => word.length >= 7 && word.length <= 10 && word[0] === 'g' && !NOT_GUARDIANS.has(word) && ['guardian', 'guardians', 'guardiao'].some(name => wordEdits(word, name, 1) <= 1);
/** Days and hours people name in full: the short forms ("ter", "sex", "sat") are ordinary words here, and "a segunda" may be the second of a list. */
const NAMED_TIME = /(?:mon|tues|wednes|thurs|fri|satur|sun)day|-feira|week ?day|week ?end|uteis|util|fi(?:m|ns|nais|nal) de semana|sabado|domingo|segundas|tercas|quartas|quintas|sextas|(?:segunda|terca|quarta|quinta|sexta)\s+(?:a|ate|e)\s+(?:segunda|terca|quarta|quinta|sexta)|\d|noon|midnight|mei[ao][- ](?:dia|noite)|every ?day|daily|diari|tod[ao]/;

/** "My two pools": more than one, and few enough to be a count of what a person has. */
const COUNT = /^(?:[2-9]|1\d)$/;
export type GuardianText = { readonly text: string; readonly language: Language; readonly words: readonly GuardianWord[]; /** A word this vocabulary does not have, or a question about how something works. */ readonly odd: boolean };
/** Every word of a message in order, with its place. Fillers are left out, and nothing else is. */
export function guardianWords(text: string, fallback: Language): GuardianText {
  const folded = foldText(text), language = conditionLanguage(text, fallback), words: GuardianWord[] = [];
  if (text.length > 500) return { text, language, words, odd: true };
  const letters = text.replace(/[^A-Za-z]/g, ''), shouted = letters.length > 12 && letters.replace(/[^A-Z]/g, '').length > letters.length * 0.6;
  const times = timed(wordsOf(text, language).words).flatMap(w => w.k === 'WHEN' && NAMED_TIME.test(folded.slice(w.at, w.end)) ? [w] : []);
  let odd = false;
  for (let i = 0; i < text.length;) {
    if (/[\s"'“”«»*_()[\]]/.test(folded[i]!)) { i++; continue; }
    const push = ({ end, ...made }: Ended) => { words.push({ ...made, at: i, end } as GuardianWord); i = Math.max(end, i + 1); };
    if (matchAt(ABOUT, folded, i) && !matchAt(ASKS_TO_LOOK, folded, i) || matchAt(ADDRESS, text, i)) { odd = true; break; }
    // "After 2 hours" is a stretch of time and "after 2pm" an hour of the day.
    const when = times.find(w => w.at === i), lasting = when ? phraseAt(folded, i) : null;
    if (when && !(lasting?.k === 'HOLD' && lasting.after)) { push({ k: 'WHEN', items: when.items, unclear: when.unclear, end: when.end }); continue; }
    if (matchAt(POLITE, folded, i)) { i = POLITE.lastIndex; continue; }
    // "SOL/USDC", "ETH-USDC": the two assets of one pool. A slash between two tickers nobody listed is a pair too.
    const pair = matchAt(PAIR, text, i), sides = pair ? [pair[1]!, pair[3]!] : [];
    if (pair && (sides.every(side => KNOWN.test(side)) || pair[2] === '/' && !shouted && sides.every(side => KNOWN.test(side) || TICKER_LIKE.test(side)))) { push({ ...assetNamed(sides), end: PAIR.lastIndex }); continue; }
    const phrase = phraseAt(folded, i), fresh = !LETTER.test(folded[i - 1] ?? ' ');
    if (phrase) { push(phrase); continue; }
    // "1m" by itself is a million; as minutes it follows "for" or "every" and was read above.
    const time = fresh ? timeAt(folded, i) : null;
    if (time && !/\dm$/.test(folded.slice(i, time.end))) { push({ k: 'TIME', minutes: time.value, end: time.end }); continue; }
    const number = fresh && !matchAt(SLIPS, folded, i) ? numberAt(folded, i, language) : null, place = number && /^(?:st|nd|rd|th|º|ª|[oa](?![\p{L}\p{N}]))/u.test(folded.slice(number.end));
    if (number && !place && (!number.bare || ['CMP', 'TO', 'BY', 'REACH', 'MOVE'].includes(lastKind(words) ?? '') || ['OWN', 'ALL'].includes(lastKind(words) ?? '') && COUNT.test(number.value.value ?? ''))) { push({ k: 'NUM', n: number.value, end: number.end }); continue; }
    let found: { readonly made: Kind | 'FILL'; readonly end: number } | null = null;
    for (const { pattern, make } of RULES) {
      const match = matchAt(pattern, folded, i), end = pattern.lastIndex;
      const made = match?.[0].length ? make(match, { words, raw: text.slice(i, end), before: folded.slice(Math.max(0, i - 24), i), after: folded.slice(end), language }) : null;
      if (made) { found = { made, end }; break; }
    }
    if (found) { if (found.made === 'FILL') i = found.end; else push({ ...found.made, end: found.end }); continue; }
    const word = matchAt(ANY, folded, i)?.[0] ?? folded[i]!, end = i + word.length, bare = word.replace(/['.]+$/, ''), ticker = shouted ? null : matchAt(TICKER, text, i);
    if (mistyped(bare)) push({ k: 'GUARD', many: bare.endsWith('s'), end });
    else if (FILLERS.has(bare) || !LETTER.test(word)) i = end;
    else if (ticker && !NOT_TICKERS.has(ticker[1]!.toUpperCase())) push({ ...assetNamed([ticker[1]!]), end: TICKER.lastIndex });
    else { odd = true; push({ k: 'ODD', end }); }
  }
  // "My three pools", "all 5 positions": a count of what they have, which changes nothing.
  const counts = (w: GuardianWord, i: number) => w.k === 'NUM' && w.n.unit === null && COUNT.test(w.n.value ?? '') && ['OWN', 'ALL'].includes(words[i - 1]?.k ?? '') && words.slice(i + 1, i + 3).some(next => 'many' in next && next.many);
  // "Don't prepare anything, just notify me": what is asked is the rest.
  const refused = (i: number): boolean => { const at = words[i]?.k === 'RECIPE' ? i - 1 : i; return words[at]?.k === 'NOT' && words[at + 1]?.k === 'PREPARE' || words[at]?.k === 'PREPARE' && words[at - 1]?.k === 'NOT'; }, told = hasWord(words, 'TELL');
  return { text, language, words: words.filter((w, i) => !counts(w, i) && !(told && refused(i))), odd };
}
