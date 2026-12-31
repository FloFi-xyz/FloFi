// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001 (P08, P09): FloFi's one question about what a Guardian request leaves open (`guardian-authoring.ts`), and the person's answer put back in its place. An answer or a
 * pressed option only rewrites that place, in the language of the request, and the whole message is read again by the same reader. So an answer can never set what the words themselves could not, and the
 * request that is kept between two messages is always the person's own.
 *
 * One question at a time and short. An option is a reading of what was said, never a number of FloFi's. Pure: no I/O, clock or wallet.
 */
import { inUnit } from '../automations/expression.ts';
import { GUARDIAN_LIMITS, GUARDIAN_TYPES, guardianChange, guardianMetricText, guardianTypeText, type GuardianMetric, type GuardianRecipe, type GuardianType } from '../automations/guardian.ts';
import type { Language } from '../i18n/language.ts';
import { translate } from '../i18n/translate.ts';
import { foldText } from './condition-words.ts';
import type { GuardianQuestion, GuardianQuestionCode } from './guardian-authoring.ts';
import { guardianWords, hasWord as has, shiftedDecimal, wordsOfKind as of, type GuardianAmount, type GuardianText, type GuardianWord } from './guardian-words.ts';

/** `request`: the person's message with this option written into it. */
export type GuardianChoice = { readonly label: string; readonly request: string };
export type GuardianAsk = { readonly question: GuardianQuestion; readonly text: string; readonly choices: readonly GuardianChoice[] };

/** One sentence for each thing that can be open. {0}: what the person wrote, or the figure it is about. */
const ASKED: Readonly<Record<GuardianQuestionCode, string>> = Object.freeze({
  TYPE: 'What should FloFi watch?', VALUE: 'Which number for {0}?', LEVEL: 'Which number for {0}?', POINTS: 'Is {0} in percentage points?', PERCENT: 'Do you mean {0}?', USD: 'How much is that in US dollars?',
  READING: 'Which number is {0}?', DIRECTION: 'Above or below {0}?', RATE: 'The loan rate or the deposit rate?', PEG: 'FloFi watches the distance from the peg, up or down. More than {0}?',
  HOLD: 'Is “{0}” about all of it, or only the last part?', TIME: 'For how long, from 5 minutes to 7 days?', WINDOW: 'FloFi measures the change from its first check. Go on that way?', TIMES: 'Which days and hours?',
  GROUPING: 'Write it again with only “and”, or only “or”.', TOO_MANY: 'One Guardian compares at most {0} figures. Which ones should it keep?', ONE_KIND: 'One Guardian watches one kind of position. Ask for one at a time.',
  RECIPE: 'What should FloFi prepare?', AMOUNT: 'FloFi works out the amount when you open the alert. Go on without {0}?', TARGET: 'Until which health factor or LTV?', CONVERT_TO: 'Convert into which coin?',
  NOT_STATED: 'Only Aave states a health factor. What should FloFi watch instead?', WIDTH: 'Is {0} on each side of the price, or in total?', SLIPPAGE: 'Which max price difference, from 0.01% to 3%?', WHICH: 'Which number should change?', NOT_OFFERED: 'FloFi does not have that figure.' });
/** What stops a request comes before what only completes it, and what it watches before what it prepares. */
const ORDER: readonly GuardianQuestionCode[] = ['NOT_OFFERED', 'ONE_KIND', 'TOO_MANY', 'TYPE', 'GROUPING', 'NOT_STATED', 'RATE', 'READING', 'USD', 'PERCENT', 'POINTS', 'LEVEL', 'VALUE', 'DIRECTION', 'PEG', 'WINDOW', 'TIME', 'TIMES', 'HOLD',
  'WHICH', 'RECIPE', 'AMOUNT', 'CONVERT_TO', 'TARGET', 'WIDTH', 'SLIPPAGE'];

/** The words an option writes into a request, in the language of the request and not of the page. */
type Said = readonly [en: string, pt: string];
const TYPE_WORDS: Readonly<Record<GuardianType, Said>> = { LENDING: ['for my loans', 'dos meus empréstimos'], LIQUIDITY: ['for my pools', 'das minhas pools'], STABLECOIN: ['for my stablecoins', 'das minhas stablecoins'],
  YIELD: ['for my deposits', 'dos meus depósitos'], IDLE: ['for my idle balance', 'do meu saldo parado'], REWARDS: ['for my rewards', 'das minhas recompensas'], ALLOCATION: ['for my allocation', 'da minha alocação'] };
export const STEP_LABELS: Readonly<Record<GuardianRecipe['kind'], string>> = { REPAY: 'repay part of the debt', ADD_COLLATERAL: 'add collateral', WITHDRAW: 'withdraw the deposit', COLLECT: 'collect the fees', COLLECT_BRIDGE: 'collect the fees and send them to Arbitrum as ETH', EXIT: 'close the position',
  MIGRATE: 'move the deposit to another market', REBALANCE: 'rebalance the position', CONVERT: 'convert the stablecoin', SUPPLY: 'supply the available balance', ALLOCATE: 'rebalance the portfolio' };
/** What the reader of the person's own words knows. Sending the fees on is only said in the closed fields of a call or a card. */
const STEP_WORDS: Readonly<Record<Exclude<GuardianRecipe['kind'], 'COLLECT_BRIDGE'>, Said>> = { REPAY: ['a repayment', 'um pagamento'], ADD_COLLATERAL: ['more collateral', 'mais garantia'], WITHDRAW: ['a withdrawal', 'um saque'],
  COLLECT: ['collecting the fees', 'a coleta das taxas'], EXIT: ['an exit', 'uma saída'], MIGRATE: ['a migration', 'uma migração'], REBALANCE: ['a rebalance', 'um rebalanceamento'], CONVERT: ['a conversion', 'uma conversão'],
  SUPPLY: ['a deposit', 'um depósito'], ALLOCATE: ['a rebalance of the portfolio', 'um rebalanceamento da carteira'] };
/** How a request names each figure, so the reader finds that one and no other. Absent: no word tells it from the others beside it. */
export const METRIC_PHRASES: Readonly<Partial<Record<GuardianMetric, Said>>> = { HEALTH_FACTOR: ['health factor', 'fator de saúde'], LTV: ['LTV', 'LTV'], LIQUIDATION_DISTANCE: ['distance to liquidation', 'distância até a liquidação'],
  COLLATERAL_USD: ['collateral', 'garantia'], DEBT_USD: ['debt', 'dívida'], BORROW_APY: ['borrow rate', 'taxa do empréstimo'], SUPPLY_APY: ['deposit rate', 'taxa do depósito'],
  IMPERMANENT_LOSS: ['impermanent loss', 'perda impermanente'], MARKET_LIQUIDITY_USD: ['available liquidity', 'liquidez disponível'], RANGE_DISTANCE: ['range edge', 'borda da faixa'], POSITION_USD: ['position value', 'valor da posição'], POOL_TVL_USD: ['TVL', 'TVL'],
  FEES_USD: ['fees to collect', 'taxas a coletar'], PEG_DEVIATION: ['peg', 'paridade'], EXPOSURE_USD: ['exposure', 'exposição'], MARKET_APY_BASE: ['base APY', 'APY base'], MARKET_APY_REWARD: ['rewards APY', 'APY de recompensas'],
  MARKET_TVL_USD: ['TVL', 'TVL'], AVAILABLE_BALANCE: ['idle balance', 'saldo parado'], AVAILABLE_USD: ['idle balance', 'saldo parado'], BEST_APY: ['APY', 'APY'] };
/** The coins FloFi can convert into: the issuers' own (`price-assets.ts`). */
const COINS = ['USDC', 'USDT'] as const;

type Edit = readonly [at: number, end: number, text: string];
type NumberWord = Extract<GuardianWord, { k: 'NUM' }>;
/** A question beside the request it is about: the words inside of its place, and the number of them. `say`: words in the language of the request. `close`: where the request ends, before its full stop. */
type Place = { readonly read: GuardianText; readonly question: GuardianQuestion; readonly words: readonly GuardianWord[]; readonly number: NumberWord | undefined; readonly say: (...words: Said) => string; readonly close: number };
function placeOf(read: GuardianText, question: GuardianQuestion): Place {
  const words = question.end > 0 ? read.words.filter(w => w.at >= question.at && w.end <= question.end) : read.words;
  return { read, question, words, number: of(words, 'NUM')[0], say: (en, pt) => read.language === 'PT' ? pt : en, close: read.text.replace(/[\s.!?]+$/, '').length };
}
const rewritten = (text: string, edits: readonly Edit[]): string => [...edits].sort((a, b) => b[0] - a[0]).reduce((out, [at, end, words]) => `${out.slice(0, at)}${words}${out.slice(end)}`, text)
  .replace(/\s+([,.;!?])/g, '$1').replace(/[ \t]{2,}/g, ' ').trim();
const beside = (word: { readonly end: number }, text: string): Edit => [word.end, word.end, ` ${text}`];
const added = ({ read, close }: Place, text: string): Edit => [close, read.text.length, ` ${text}`];
const between = (words: readonly GuardianWord[], text: string): Edit => [words[0]!.at, words.at(-1)!.end, text];
/** An amount as a request writes it: with one reading wherever it stands, so three decimals never look like thousands ("1.234"). */
function written({ say }: Place, value: string, unit: GuardianAmount['unit'], symbol: string | null = null): string {
  const number = /^\d{1,3}\.\d{3}$/.test(value) ? `${value}0` : value;
  return unit === 'USD' ? `$${number}` : unit === 'PERCENT' ? `${number}%` : unit === 'POINTS' ? `${number} ${say('percentage points', 'pontos percentuais')}` : unit === 'ASSET' && symbol ? `${number} ${symbol}` : number;
}
/** And as a person reads it. */
const shown = (value: string, unit: GuardianAmount['unit'], symbol: string | null, language: Language): string => inUnit(unit === null || unit === 'OTHER' ? 'RATIO' : unit, value, symbol ?? '', language);
const half = (value: string): string => { const [whole = '0', fraction = ''] = value.split('.'); return shiftedDecimal((BigInt(whole + fraction) * 5n).toString(), -(fraction.length + 1)); };
const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
/** Whether the open side is of a move ("by 2 points") and not of a level. */
const farOf = ({ metric, amount }: GuardianQuestion): boolean => { const change = metric ? guardianChange(metric) : null; return change !== null && amount?.unit === (change === 'POINTS' ? 'POINTS' : 'PERCENT'); };

/** The number of a comparison with another side in front of it: "above 1.5", "rises by more than 2 points". */
function sided({ read, question, words, number, say }: Place, way: 'UP' | 'DOWN'): Edit[] | null {
  if (!number) return null;
  if (farOf(question)) {
    // A lone "more than" keeps its place after the new word.
    const before = read.words[read.words.indexOf(number) - 1], at = before?.k === 'CMP' ? before.at : number.at;
    return [[at, at, `${way === 'UP' ? say('rises by', 'subir') : say('falls by', 'cair')} `]];
  }
  // Two sides that contradict each other ("falls above 1.5") are both replaced.
  return [[words.length > 1 ? words[0]!.at : number.at, number.at, `${way === 'UP' ? say('above', 'acima de') : say('below', 'abaixo de')} `]];
}
/** A step to prepare, in the place of the one that was named or after "prepare". */
function stepped({ read }: Place, text: string): Edit[] | null {
  const named = of(read.words, 'RECIPE'), [prepare] = of(read.words, 'PREPARE');
  return named.length ? named.map((w, i): Edit => [w.at, w.end, i ? '' : text]) : prepare ? [beside(prepare, text)] : null;
}
/** The coin after "to", in the place of the one FloFi cannot convert into, or added to the step. */
function into({ read, say }: Place, symbol: string): Edit[] | null {
  const step = of(read.words, 'RECIPE').at(-1) ?? of(read.words, 'PREPARE').at(-1), to = read.words.findLastIndex(w => w.k === 'TO'), named = to < 0 ? undefined : read.words.slice(to).find(w => w.k === 'ASSET');
  return named ? [[named.at, named.end, symbol]] : step ? [beside(step, `${say('to', 'para')} ${symbol}`)] : null;
}
/** What the words can mean, each one written into the request. Never a number FloFi thought of. */
function choicesOf(place: Place, language: Language): readonly GuardianChoice[] {
  const { read, question, words, number, say } = place, { amount } = question, value = amount?.value ?? null, t = (key: string, ...params: string[]) => translate(language, key, ...params);
  const option = (label: string, edits: readonly Edit[] | null): GuardianChoice[] => edits ? [{ label, request: rewritten(read.text, edits) }] : [];
  /** The same number, counted in this. */
  const as = (unit: GuardianAmount['unit'], given = value) => given === null || !number ? [] : option(shown(given, unit, amount?.symbol ?? null, language), [[number.at, number.end, written(place, given, unit, amount?.symbol ?? null)]]);
  switch (question.code) {
    case 'TYPE': return GUARDIAN_TYPES.flatMap(type => option(guardianTypeText(type, language), [added(place, say(...TYPE_WORDS[type]))]));
    case 'POINTS': return as('POINTS');
    case 'PERCENT': return as('PERCENT');
    case 'USD': return amount?.unit === null ? as('USD') : [];
    case 'READING': return amount ? amount.readings.flatMap(reading => as(amount.unit, reading)) : [];
    case 'DIRECTION': { const far = farOf(question); return [...option(t(far ? 'Up' : 'Above'), sided(place, 'UP')), ...option(t(far ? 'Down' : 'Below'), sided(place, 'DOWN'))]; }
    case 'RATE': {
      const [rate] = of(words, 'FIGURE'), named = (text: string): readonly Edit[] | null => rate ? [[rate.at, rate.end, text]] : null;
      return [...option(t('Loan rate'), named(say('borrow rate', 'taxa do empréstimo'))), ...option(t('Deposit rate'), named(say('deposit rate', 'taxa do depósito')))];
    }
    case 'PEG': return value === null || !words.length ? [] : option(t('More than {0}', shown(value, 'PERCENT', null, language)), [between(words, `${say('deviates more than', 'desviar mais de')} ${written(place, value, 'PERCENT')}`)]);
    case 'HOLD': {
      const [time] = words, start = of(read.words, 'IF').at(-1), or = of(read.words, 'OR').at(-1);
      if (!time || !question.end || !start || !or) return [];
      return [...option(t('All of it'), [[time.at, time.end, ''], beside(start, `${read.text.slice(time.at, time.end)},`)]), ...option(t('Only the last part'), [[or.at, or.end, '||']])];
    }
    case 'WINDOW': return words[0] && question.end ? option(t('From the first check'), [[words[0].at, words[0].end, '']]) : [];
    case 'GROUPING': {
      // "A, B", and "when A and when B": the comma, or the "and" with its own "when", becomes the word that says it.
      const events = of(words, 'IF'), signs = events.length ? of(words, 'AND') : of(words, 'COMMA'), joined = (text: string) => [...signs.map((w): Edit => [w.at, w.end, `${w.k === 'COMMA' ? ' ' : ''}${text}`]), ...events.map((w): Edit => [w.at, w.end, ''])];
      return has(words, 'OR') || !signs.length || has(words, 'AND') && !events.length ? [] : [...option(t('All of them (and)'), joined(say('and', 'e'))), ...option(t('Any of them (or)'), joined(say('or', 'ou')))];
    }
    // "My pool is out of range and my health factor is below 1.5": two Guardians, each with its own half.
    case 'ONE_KIND': { const [and, more] = of(words, 'AND'); return and && !more && question.end && !question.metric && !has(words, 'OR', 'COMMA') ? option(t('One for each'), [[and.at, and.end, '||']]) : []; }
    case 'RECIPE': return (question.recipes ?? []).flatMap(recipe => recipe === 'COLLECT_BRIDGE' ? [] : option(capital(t(STEP_LABELS[recipe])), stepped(place, say(...STEP_WORDS[recipe]))));
    case 'AMOUNT': return number ? option(t('Go on without that'), [[read.text.slice(0, number.at).replace(/\s+(?:of|for|with|de|com|por)\s+$/i, ' ').length, number.end, '']]) : [];
    case 'CONVERT_TO': { const watched = of(read.words, 'ASSET').flatMap(w => w.symbols); return COINS.filter(coin => !watched.includes(coin)).flatMap(coin => option(coin, into(place, coin))); }
    case 'WIDTH': {
      if (value === null || !number || amount?.unit !== 'PERCENT') return [];
      const side = (label: string, width: string) => (width.split('.')[1]?.length ?? 0) > 2 ? [] : option(t(label, shown(value, 'PERCENT', null, language)), [[number.at, number.end, `${written(place, width, 'PERCENT')} ${say('on each side', 'de cada lado')}`]]);
      return [...side('{0} on each side', value), ...side('{0} in total', half(value))];
    }
    case 'WHICH': return (question.metrics ?? []).flatMap(metric => { const phrase = METRIC_PHRASES[metric]; return phrase ? option(capital(guardianMetricText(metric, language)), [added(place, say(...phrase))]) : []; });
    // Another figure has another number, so the one of the health factor goes with it.
    case 'NOT_STATED': return !words.length ? [] : [...option(capital(guardianMetricText('LIQUIDATION_DISTANCE', language)), [between(words, say('I get close to liquidation', 'eu chegar perto da liquidação'))]), ...option(capital(guardianMetricText('LTV', language)), [between(words, say('my LTV rises', 'meu LTV subir'))])];
    case 'VALUE': case 'LEVEL': case 'TIME': case 'TIMES': case 'TOO_MANY': case 'TARGET': case 'SLIPPAGE': case 'NOT_OFFERED': return [];
  }
}

/** FloFi's question about the first thing a request leaves open, or null when nothing is. `missing`: of `guardianDraft`, or of an edit that was refused (`guardianEdited`). */
export function guardianQuestion(message: string, missing: readonly GuardianQuestion[], language: Language): GuardianAsk | null {
  const question = ORDER.flatMap(code => missing.find(item => item.code === code) ?? [])[0];
  if (!question) return null;
  const { code, metric, amount } = question, place = placeOf(guardianWords(message, language), question), choices = choicesOf(place, language), t = (key: string, ...params: string[]) => translate(language, key, ...params);
  const quote = place.number ? message.slice(place.number.at, place.number.end) : '', counted = (unit: GuardianAmount['unit']) => amount?.value ? shown(amount.value, unit, amount.symbol, language) : quote;
  const text = (): string => {
    switch (code) {
      case 'NOT_OFFERED': return t(ASKED.NOT_OFFERED);
      case 'VALUE': case 'LEVEL': return metric ? t(ASKED[code], guardianMetricText(metric, language)) : t('Which number?');
      case 'POINTS': case 'PERCENT': case 'PEG': return t(ASKED[code], counted('PERCENT'));
      case 'READING': return t(ASKED.READING, quote);
      case 'AMOUNT': return t(ASKED.AMOUNT, counted(amount?.unit ?? null));
      case 'DIRECTION': return t(farOf(question) ? 'Up or down by {0}?' : ASKED.DIRECTION, counted(amount?.unit ?? null));
      case 'HOLD': return question.end ? t(ASKED.HOLD, message.slice(question.at, question.end).trim()) : t('It has more than one time. Say the whole condition again.');
      case 'TIME': return has(place.words, 'EVERY') ? t('How often, from 5 minutes to 24 hours?') : t(ASKED.TIME);
      case 'TOO_MANY': return t(ASKED.TOO_MANY, String(GUARDIAN_LIMITS.predicates));
      case 'GROUPING': return t(choices.length ? 'Should all of these be true (and), or is any one of them enough (or)?' : ASKED.GROUPING);
      case 'TARGET': return t(metric === 'LTV' ? 'Until which LTV?' : ASKED.TARGET);
      case 'ONE_KIND': return t(!question.end ? 'A Guardian keeps its type. Create a new one instead.' : metric === 'AVAILABLE_BALANCE' ? 'One Guardian counts one asset. Ask for one at a time.' : ASKED.ONE_KIND);
      case 'WIDTH': return choices.length ? t(ASKED.WIDTH, counted('PERCENT')) : t('How wide, in percent on each side of the price?');
      default: return t(ASKED[code]);
    }
  };
  return { question, text: text(), choices };
}

const PLACES = ['first|primeir[oa]|1|um|one', 'second|segund[oa]|2|dois|two', 'third|terceir[oa]|3|tres|three', 'fourth|quart[oa]|4|quatro|four', 'fifth|quint[oa]|5|cinco|five', 'sixth|sext[oa]|6|seis|six']
  .map(words => new RegExp(`^(?:the |a |o |option |opcao |number |numero )?(?:${words})(?: one| opcao)?$`));
const AGREES = new RegExp('^(?:yes|yeah|yep|correct|right|exactly|ok(?:ay)?|sure|that one|this one|go on|sim|isso(?: mesmo)?|exato|certo|correto|pode ser|esse|essa|segue|pode seguir|'
  + '(?:us )?dollars?|(?:em )?dolar(?:es)?|in (?:us )?dollars|percent|por ?cento|(?:percentage )?points|pontos(?: percentuais)?)$');
const RISES = /^(?:up|above|over|higher|more|acima|mais|subir|subida|alta|para cima)$/, FALLS = /^(?:down|below|under|lower|less|abaixo|menos|cair|queda|baixa|para baixo)$/;
/** Words that ask for something else: a message with one of them is a request of its own, and never an answer. */
const REQUESTS: readonly GuardianWord['k'][] = ['IF', 'TELL', 'CREATE', 'PAUSE', 'RESUME', 'DELETE', 'EDIT', 'SHOW', 'ASK', 'STATUS', 'HISTORY', 'HAPPENED', 'WATCH', 'GUARD', 'ALERTS'];
/** Questions whose options are not told apart by a number, so "2" is the second of them and never an amount. */
const LISTED: ReadonlySet<GuardianQuestionCode> = new Set(['TYPE', 'RECIPE', 'WHICH', 'HOLD', 'GROUPING', 'RATE', 'READING', 'CONVERT_TO', 'NOT_STATED']);
/**
 * The person's answer written into the request, for the reader to read whole again, or null when it is no answer to this question. An option by its words or its place, "yes" to the only one, or
 * the missing words themselves ("below 1.4", "2 hours", "USDT").
 */
export function guardianAnswered(message: string, missing: readonly GuardianQuestion[], answer: string, language: Language): string | null {
  const ask = guardianQuestion(message, missing, language), reply = answer.trim().replace(/[.!?]+$/, ''), folded = foldText(reply);
  if (!ask || !reply) return null;
  const { choices, question } = ask, order = PLACES.findIndex(words => words.test(folded)), counts = LISTED.has(question.code) || !/^\d/.test(folded);
  const picked = choices.find(choice => foldText(choice.label) === folded) ?? (order >= 0 && counts ? choices[order] : undefined) ?? (choices.length === 1 && AGREES.test(folded) ? choices[0] : undefined);
  if (picked) return picked.request;
  const place = placeOf(guardianWords(message, language), question), at = optionSaid(place, folded, choices), edits = at === null ? filled(place, guardianWords(reply, language)) : null;
  const next = at !== null ? choices[at]?.request : edits ? rewritten(message, edits) : null;
  return next && next !== message && !guardianWords(next, language).odd ? next : null;
}
/** Which option an answer means when it says it in other words: "both", "each side", "loan". Null: none. */
function optionSaid({ question: { code } }: Place, folded: string, choices: readonly GuardianChoice[]): number | null {
  const one = (first: RegExp, second: RegExp) => first.test(folded) ? 0 : second.test(folded) ? 1 : null;
  if (choices.length < 2) return null;
  switch (code) {
    case 'DIRECTION': return one(RISES, FALLS);
    case 'GROUPING': return one(/^(?:and|all|both|e|tod[oa]s?|amb[oa]s|tudo)\b/, /^(?:or|any|either|ou|qualquer)\b/);
    case 'HOLD': return one(/^(?:all|both|everything|tudo|para tudo|tod[oa]s?|amb[oa]s|os dois|as duas)\b/, /\b(?:last|only|ultim[oa]|so|apenas)\b/);
    case 'WIDTH': return /\d/.test(folded) ? null : one(/\b(?:each|cada|side|lado|both)\b/, /\b(?:total|all|tudo|inteira|whole)\b/);
    case 'RATE': return one(/\b(?:loan|borrow\w*|debt|emprestimo|divida)\b/, /\b(?:deposit|supply|lending|deposito|aplicacao)\b/);
    default: return null;
  }
}
/** The words of an answer in the place of what was missing, or null when they are not what was asked. */
function filled(place: Place, answer: GuardianText): readonly Edit[] | null {
  const { read, question, words, number, say } = place, { code } = question, replied = answer.words, [given, second] = of(replied, 'NUM'), [sign] = of(replied, 'CMP');
  if (answer.odd || !replied.length || second || has(replied, ...REQUESTS)) return null;
  const only = (...kinds: readonly GuardianWord['k'][]) => replied.every(w => kinds.includes(w.k)), text = (w: GuardianWord) => answer.text.slice(w.at, w.end), end = { end: question.end || place.close };
  /** The number of the answer in the unit that was asked for, when it says no other. */
  const amount = (unit: GuardianAmount['unit']): string | null => !given || given.n.value === null || given.n.unit !== null && given.n.unit !== unit ? null : written(place, given.n.value, unit);
  switch (code) {
    case 'VALUE': case 'LEVEL': {
      if (!given || !only('NUM', 'CMP', 'TO', 'FIGURE', 'MOVE', 'COMMA', 'OWN')) return null;
      const [move] = of(words, 'MOVE'), level = move && move.way !== 'BOTH' ? move.way === 'DOWN' ? say('below', 'abaixo de') : say('above', 'acima de') : has(words, 'BY') ? say('to', 'para') : '';
      // "Falls by 20%" answered with 1.5: the level it falls to. "Raise it by 0.2": the number it becomes.
      if (number && code === 'LEVEL') return [between(words, `${sign ? text(sign) : level} ${text(given)}`)];
      return number ? [[number.at, number.end, text(given)]] : [beside(end, `${sign ? text(sign) : move ? say('to', 'para') : ''} ${text(given)}`)];
    }
    case 'USD': case 'PERCENT': case 'POINTS': { const value = amount(code); return value && number && only('NUM', 'CMP') ? [[number.at, number.end, value]] : null; }
    case 'READING': return given && given.n.value && number ? [[number.at, number.end, written(place, given.n.value, question.amount?.unit ?? given.n.unit, question.amount?.symbol)]] : null;
    case 'DIRECTION': return sign && number && only('CMP', 'NUM') ? [[words.length > 1 ? words[0]!.at : number.at, number.end, `${text(sign)} ${given ? text(given) : read.text.slice(number.at, number.end)}`]] : null;
    case 'PEG': { const value = amount('PERCENT'); return value && only('NUM', 'CMP') && words.length ? [between(words, `${say('deviates more than', 'desviar mais de')} ${value}`)] : null; }
    case 'TIME': {
      const [time] = of(replied, 'TIME', 'HOLD', 'SPAN', 'EVERY'), [old] = of(words, 'TIME', 'HOLD', 'SPAN', 'EVERY');
      if (!time?.minutes || !old || !question.end || replied.length !== 1) return null;
      return [[old.at, old.end, `${old.k === 'EVERY' ? say('every', 'a cada') : old.k === 'TIME' ? '' : say('for', 'por')} ${time.minutes} ${say('minutes', 'minutos')}`]];
    }
    case 'TYPE': return has(replied, 'KIND', 'POSITION', 'FIGURE', 'DEFI') && !given ? [added(place, `${say('for', 'de')} ${answer.text}`)] : null;
    case 'RECIPE': return of(replied, 'RECIPE').some(w => w.recipe !== 'FIX') ? stepped(place, answer.text) : null;
    case 'TARGET': {
      if (!given || !only('NUM', 'FIGURE', 'UNTIL', 'TO', 'CMP', 'OWN')) return null;
      // "50%" and "LTV 50" are a loan-to-value; a bare number is a health factor.
      const share = given.n.unit === 'PERCENT' || question.metric === 'LTV' || of(replied, 'FIGURE').some(w => w.figure === 'LTV') ? amount('PERCENT') : null, goal = share ? `LTV ${share}` : `${say('health factor', 'fator de saúde')} ${text(given)}`;
      return number ? [[number.at, number.end, goal]] : [beside(end, `${say('until', 'até')} ${goal}`)];
    }
    case 'CONVERT_TO': { const [coin, other] = of(replied, 'ASSET').flatMap(w => w.symbols); return coin && !other && only('ASSET', 'TO') ? into(place, coin) : null; }
    case 'WIDTH': { const value = amount('PERCENT'); return value && number && only('NUM', 'EACHSIDE') ? [[number.at, number.end, `${value} ${say('on each side', 'de cada lado')}`]] : null; }
    case 'SLIPPAGE': { const value = amount('PERCENT'); return value && only('NUM') && question.end ? [[question.at, question.end, `slippage ${value}`]] : null; }
    case 'WHICH': return has(replied, 'FIGURE', 'KIND') && !given ? [added(place, answer.text)] : null;
    case 'NOT_STATED': return of(replied, 'FIGURE').some(w => w.figure === 'LTV' || w.figure === 'LIQUIDATION') && words.length ? [between(words, answer.text)] : null;
    case 'RATE': case 'AMOUNT': case 'TIMES': case 'WINDOW': case 'HOLD': case 'GROUPING': case 'TOO_MANY': case 'ONE_KIND': case 'NOT_OFFERED': return null;
  }
}
