// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001 (P08, P09): what a request to create or change a Guardian says, read into the closed parts the server takes (`automations/guardian.ts`), in English and
 * Portuguese. Three rules hold for every sentence:
 *
 *   the person's own numbers    each number, unit, direction and duration of a condition comes from the words. What they did not say is FloFi's starting point and marked so (`preset`,
 *                               `assumed`), or it is asked (`missing`). It is never filled in quietly
 *   points are not percent      a rate that goes "up by 2%" may go up 2 percentage points or 2% of itself, so it is asked. A level ("above 8%") and a move ("by 2 points") are never mixed
 *   one kind, one Guardian      a condition compares what one kind of position states. Two kinds joined by "or" are two Guardians; joined by "and" they are asked about
 *
 * A PREPARE recipe holds what the person chose and never an amount: the server computes amounts from the position when its owner opens the alert. Nothing here creates, changes or signs.
 *
 * Null means that the words set no condition a Guardian can watch (a price, a balance, a market nobody holds): the message is another reader's. Pure: no I/O, clock or wallet.
 */
import { EXPRESSION_LIMITS, leavesOf, nodesOf, type Comparison } from '../automations/expression.ts';
import { compareDecimals, subtractDecimals } from '../automations/decimal.ts';
import { comparesMarkets, GUARDIAN_LIMITS, GUARDIAN_RECIPES, GUARDIAN_TARGET, GUARDIAN_TYPES, guardianChange, guardianMetrics, guardianMetricUnit, guardianPreset, readGuardianExpression, type Guardian, type GuardianExpression,
  type GuardianMetric, type GuardianMode, type GuardianPredicate, type GuardianRecipe, type GuardianType, type MarketChoice } from '../automations/guardian.ts';
import type { Language } from '../i18n/language.ts';
import type { GuardianIntent } from './guardian-intent.ts';
import { guardianWords, hasWord as has, saysOwn, shiftedDecimal, wordsOfKind as of, type Figure, type GuardianAmount, type GuardianText, type GuardianWord } from './guardian-words.ts';
import { networkIdentity } from './network-registry.ts';
import type { PortfolioNetwork, PortfolioProtocol } from './portfolio-intent.ts';
import { CANONICAL_STABLECOINS } from './price-assets.ts';
import { DEFAULT_SLIPPAGE_BPS } from './slippage-policy.ts';

export type { GuardianAmount } from './guardian-words.ts';
/** Where the person said to look. `all`: every position or asset of the kind. `wallets`: every wallet of theirs, not only the one on screen. Empty lists: they named none. */
export type GuardianWhere = { readonly all: boolean; readonly wallets: 'ALL' | null; readonly protocols: readonly PortfolioProtocol[]; readonly networks: readonly PortfolioNetwork[];
  /** Symbols as written, the two of one pair for a pool. Which token each is, its owner's portfolio decides. */ readonly assets: readonly string[] };
/**
 * What is still open. TYPE what to watch · VALUE the number · POINTS whether a percentage means percentage points · PERCENT and USD the unit of a bare number · READING a number with two readings ·
 * DIRECTION above or below · LEVEL a move of a figure that is only compared with a level · RATE the loan's rate or the deposit's · PEG one side of a peg, when FloFi watches the distance · HOLD what a
 * time applies to · TIME a time that cannot be checked · WINDOW a move over a period, when FloFi compares with its first check · TIMES days or hours with two readings · GROUPING whether all have to be
 * true or one is enough · TOO_MANY comparisons · ONE_KIND two kinds of position in one condition · RECIPE what to prepare · AMOUNT of a step, which FloFi reads from the position when its owner opens the
 * alert · NOT_STATED a health factor of a protocol that has none · TARGET how far to repay · CONVERT_TO which coin · WIDTH of a new range · SLIPPAGE a limit out of bounds · WHICH comparison to change · NOT_OFFERED a figure FloFi does not have.
 */
export type GuardianQuestionCode = 'TYPE' | 'VALUE' | 'POINTS' | 'PERCENT' | 'USD' | 'READING' | 'DIRECTION' | 'LEVEL' | 'RATE' | 'PEG' | 'HOLD' | 'TIME' | 'WINDOW' | 'TIMES'
  | 'GROUPING' | 'TOO_MANY' | 'ONE_KIND' | 'RECIPE' | 'AMOUNT' | 'TARGET' | 'CONVERT_TO' | 'WIDTH' | 'SLIPPAGE' | 'WHICH' | 'NOT_STATED' | 'NOT_OFFERED';
export type GuardianQuestion = { readonly code: GuardianQuestionCode; readonly metric?: GuardianMetric; readonly amount?: GuardianAmount; readonly metrics?: readonly GuardianMetric[]; readonly recipes?: readonly GuardianRecipe['kind'][];
  /** The place in the message of the words it is about, never the words. */ readonly at: number; readonly end: number };
/** A part FloFi filled in and shows for review. CONDITION all of it · DIRECTION which side · HOLD what the time applies to · MARKETS only the asset's own network · MODE to notify · RANGE its width now. */
export type GuardianAssumed = 'CONDITION' | 'DIRECTION' | 'HOLD' | 'MARKETS' | 'MODE' | 'RECIPE' | 'RANGE' | 'SLIPPAGE' | 'KEEP';
/** What an edit sets without repeating the condition ("to 1.8", "for 3 hours", "check every 5 minutes"). `metrics`: the figures its words may mean; empty when they name none. */
export type GuardianChange = { readonly amount: GuardianAmount | null; /** "From 1.5 to 1.8": the number it takes the place of. */ readonly from: GuardianAmount | null; readonly comparison: Comparison | null; readonly minutes: number | null; readonly checkEveryMinutes: number | null;
  /** "Only on weekdays". */ readonly window: GuardianExpression['root'] | null; /** Of a request in closed fields: the parts of `window` that were said. The others are the ones it has. */ readonly during?: { readonly weekdays?: readonly number[]; readonly from?: string; readonly to?: string };
  readonly metrics: readonly GuardianMetric[] };
export type GuardianSaid = {
  /** Null: several kinds (`guardianDrafts` reads each), or none, and then `missing` asks. */ readonly type: GuardianType | null;
  /** Null only for an edit that does not say it. */ readonly mode: GuardianMode | null; readonly scope: GuardianWhere;
  /** Exactly what the words compare, in the form `readGuardianExpression` keeps. Null while part of it is missing, and for an edit that states no condition of its own (`change`). */ readonly expression: GuardianExpression | null;
  readonly recipe: GuardianRecipe | null; /** "At most once a day", "and tell me when it is over": null when not said. */ readonly cooldownMinutes: number | null; readonly recovery: boolean | null;
  readonly change: GuardianChange | null; readonly missing: readonly GuardianQuestion[];
  /** The condition, or a part of it, is FloFi's starting point and not the person's words. */ readonly preset: boolean; readonly assumed: readonly GuardianAssumed[];
};

// ── Small readings of the words ──────────────────────────────────────────────────────────────────────────────────────────────────────────
type Words = readonly GuardianWord[];
type Place = readonly [at: number, end: number];
const spanOf = (words: Words): Place => words.length ? [Math.min(...words.map(w => w.at)), Math.max(...words.map(w => w.end))] : [0, 0];
const question = (code: GuardianQuestionCode, words: Words, more: Omit<GuardianQuestion, 'code' | 'at' | 'end'> = {}): GuardianQuestion => { const [at, end] = spanOf(words); return { code, ...more, at, end }; };
const figures = (words: Words, ...names: readonly Figure[]) => words.some(w => w.k === 'FIGURE' && names.includes(w.figure));
const kinds = (words: Words, ...types: readonly GuardianType[]) => words.some(w => w.k === 'KIND' && types.includes(w.type));
const distinct = <T,>(items: readonly T[]): readonly T[] => [...new Set(items)];
const LENDERS: ReadonlySet<PortfolioProtocol> = new Set(['Aave V3', 'Kamino Lend', 'Jupiter Lend']);
const steps = (words: Words, ...names: readonly GuardianRecipe['kind'][]) => of(words, 'RECIPE').some(w => w.recipe !== 'FIX' && names.includes(w.recipe));
const lender = (words: Words) => of(words, 'PROTOCOL').some(w => LENDERS.has(w.name)), borrowed = (words: Words) => kinds(words, 'LENDING') || steps(words, 'REPAY', 'ADD_COLLATERAL');
/** About a pool: by its name, by a protocol of pools, by its two assets ("my SOL/USDC position"), or by a step only a pool has. */
const pooled = (words: Words) => kinds(words, 'LIQUIDITY') || of(words, 'PROTOCOL').some(w => !LENDERS.has(w.name)) || of(words, 'ASSET').some(w => w.symbols.length === 2) || steps(words, 'REBALANCE') || steps(words, 'EXIT') && saysOwn(words);
const isBelow = (comparison: Comparison) => comparison === 'LT' || comparison === 'LTE';
/** Words about time, which are said of the whole comparison and never part of what it compares. */
const TIMES: ReadonlySet<GuardianWord['k']> = new Set(['HOLD', 'TIME', 'SPAN', 'WHEN', 'EVERY', 'COOL', 'ONLY', 'DAYS']);

// ── One comparison ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
type Test = { readonly comparison: Comparison; readonly value: string; readonly change?: true; readonly market?: MarketChoice };
type Compared = { readonly tests: readonly Test[]; readonly questions: readonly GuardianQuestion[]; readonly assumed: readonly GuardianAssumed[] };
/** The metric a figure is, for each kind of Guardian that has it, the most likely kind first. */
type Metrics = readonly (readonly [GuardianType, GuardianMetric])[];
type Atom = Compared & { readonly metrics: Metrics; readonly denied: boolean; /** The figure was named without a number: FloFi's starting point for it. */ readonly start?: true; readonly market?: MarketChoice;
  /** Words that say which markets, and not where to look. */ readonly taken?: Words };
/**
 * The number of one figure and how it is compared, by what the figure is measured in. `natural`: the side that matters of a risk figure ("health factor at 1.5" is about falling to it), used when
 * the words name none, and said to be FloFi's; without one the side is asked. Null: the words say two things of one figure.
 */
function comparedOf(words: Words, metric: GuardianMetric, natural: Comparison | null = null): Compared | null {
  const [number, second] = of(words, 'NUM'), [sign, other] = of(words, 'CMP'), [move, again] = of(words, 'MOVE');
  if (!number || second || other || again) return null;
  const { n } = number, change = guardianChange(metric), moved = [number, ...sign ? [sign] : [], ...move ? [move] : [], ...of(words, 'BY')];
  // A loan-to-value of "0.7" is 70%.
  const share = metric === 'LTV' && n.unit === null && n.value !== null && compareDecimals(n.value, '1') !== 1 ? shiftedDecimal(n.value, 2) : null;
  const ask = (code: GuardianQuestionCode, place: Words = [number]): Compared => ({ tests: [], questions: [question(code, place, { metric, amount: share ? { ...n, value: share, readings: [share] } : n })], assumed: [] });
  const level = (value: string): Compared => {
    // "Falls above 1.5" says two sides.
    if (sign && move && move.way !== 'BOTH' && !sign.size && (move.way === 'DOWN') !== isBelow(sign.comparison)) return ask('DIRECTION', moved);
    const stated = sign?.comparison ?? (move?.to && move.way !== 'BOTH' ? move.way === 'DOWN' ? 'LTE' : 'GTE' : null);
    if (stated) return { tests: [{ comparison: stated, value }], questions: [], assumed: [] };
    return natural ? { tests: [{ comparison: has(words, 'REACH') ? isBelow(natural) ? 'LTE' : 'GTE' : natural, value }], questions: [], assumed: ['DIRECTION'] } : ask('DIRECTION');
  };
  /** How far it went since the first check: "by more than 2 points", "at least 20%", "15%". */
  const shift = (value: string): Compared => {
    const way = move?.way ?? (has(words, 'MORE') ? 'UP' : null), strict = sign?.comparison === 'GT';
    if (sign && isBelow(sign.comparison)) return ask('LEVEL', moved);
    if (!way) return ask('DIRECTION');
    const up: Test = { comparison: strict ? 'GT' : 'GTE', value, change: true }, down: Test = { comparison: strict ? 'LT' : 'LTE', value: `-${value}`, change: true };
    return { tests: way === 'UP' ? [up] : way === 'DOWN' ? [down] : [up, down], questions: [], assumed: [] };
  };
  if (n.unit === 'OTHER') return ask('USD');
  if (n.value === null) return ask('READING');
  // "Falls below 1.5" and "falls to 1.5" say where it goes; "falls more than 20%", "falls by 2 points" and "falls 15%" how far.
  const far = Boolean(move && !move.to && (has(words, 'BY') || !sign || sign.size));
  switch (guardianMetricUnit(metric)) {
    case 'RATIO': return far || n.unit !== null ? ask('LEVEL', moved) : level(n.value);
    case 'POINTS': return n.unit === 'POINTS' ? level(n.value) : n.unit === 'PERCENT' || n.unit === null ? ask('POINTS') : ask('LEVEL', moved);
    case 'PERCENT':
      if (n.unit === 'POINTS') return change === 'POINTS' && !move?.to ? shift(n.value) : ask('LEVEL', moved);
      if (n.unit === 'USD' || n.unit === 'ASSET') return ask('LEVEL', moved);
      return far ? change === 'POINTS' ? ask('POINTS') : ask('LEVEL', moved) : n.unit === null ? ask('PERCENT') : level(n.value);
    case 'USD':
      // "The TVL falls over 20%": of an amount, a percentage can only be how far it went.
      if (n.unit === 'PERCENT') return change && !move?.to && (!sign || !isBelow(sign.comparison) && (move || sign.size)) ? shift(n.value) : ask('LEVEL', moved);
      return n.unit === 'POINTS' || n.unit === 'USD' && far ? ask('LEVEL', moved) : n.unit === 'USD' ? level(n.value) : ask('USD');
    case 'ASSET': return n.unit !== 'ASSET' && n.unit !== null || far ? ask('LEVEL', moved) : level(n.value);
    case 'STATE': return null;
  }
}
/** The networks FloFi reads a lending market on. */
const LENDING_NETWORKS: readonly PortfolioNetwork[] = ['arbitrum-one', 'base', 'ethereum', 'solana'];
/** A comparison with other markets: how much more they pay or what they pay, which of them count, and how large each has to be ("with at least $10m of TVL"). */
function marketAtom(part: Words, metrics: Metrics, denied: boolean): Atom | null {
  const tvl = part.findIndex(w => w.k === 'FIGURE' && w.figure === 'TVL'), sizes = tvl < 0 ? [] : part.flatMap((w, i) => w.k === 'NUM' && (w.n.unit === 'USD' || w.n.unit === null) ? [{ w, i }] : []).sort((a, b) => Math.abs(a.i - tvl) - Math.abs(b.i - tvl)), [size] = sizes;
  const sign = size && part.slice(0, size.i).findLast(w => w.k === 'CMP'), places = part.filter(w => w.k === 'NETWORK' || w.k === 'EVERYWHERE'), sized = size ? [part[tvl]!, size.w, ...sign ? [sign] : []] : [], number = part.findIndex(w => w.k === 'NUM' && w !== size?.w);
  // "Pays 3 points more than my deposit": what comes after the number is what it is compared with.
  const rest = part.filter((w, i) => !sized.includes(w) && w.k !== 'MOVE' && w.k !== 'BY' && !(w.k === 'CMP' && w.size && number >= 0 && i > number));
  const networks = has(part, 'EVERYWHERE') ? LENDING_NETWORKS : distinct(of(part, 'NETWORK').flatMap(w => w.networks)).filter(key => LENDING_NETWORKS.includes(key)).sort(), market: MarketChoice = { networks, minTvlUsd: size?.w.n.value ?? null };
  const questions = size && size.w.n.unit === null ? [question('USD', [size.w], { amount: size.w.n })] : size && size.w.n.value === null ? [question('READING', [size.w], { amount: size.w.n })] : [], assumed: readonly GuardianAssumed[] = networks.length ? [] : ['MARKETS'];
  if (!has(rest, 'NUM')) return { metrics, denied, tests: [], questions, assumed: ['CONDITION', ...assumed], start: true, market, taken: places };
  const found = comparedOf(rest, metrics[0]![1], 'GTE');
  // "Offers 2 points more" is at least that much: the words say it, so no side was filled in.
  return found && { metrics, denied, tests: found.tests.map(test => ({ ...test, market })), questions: [...found.questions, ...questions], assumed, taken: places };
}
/** "A liquidation alert", "um alerta de depeg": an alert called by what it watches, and not one with an "if" of its own. */
const titled = (part: Words, before: Words): boolean => has(before, 'ALERTS') && part.some(w => before.includes(w));
/** How far a coin is from its peg: one dollar, one euro or one real, as its address decides. A coin named without a word that it is the person's is a market's, and stays with the alert on its price, which knows no deviation and does not tell when it is over. */
function pegAtom(part: Words, before: Words, denied: boolean): Atom | null {
  const all = [...before, ...part], coins = of(all, 'ASSET'), metrics: Metrics = [['STABLECOIN', 'PEG_DEVIATION']], numbers = of(part, 'NUM');
  if (!kinds(all, 'STABLECOIN') && !saysOwn(all) && !titled(part, before) && !has(all, 'ALL', 'WATCH', 'GUARD', 'DEVIATES', 'RECOVER') || coins.some(w => !w.dollar && !w.foreign)) return null;
  if (!numbers.length) return { metrics, denied, tests: [], questions: [], assumed: ['CONDITION'], start: true };
  // "Falls more than 1% from its peg" names a side, and what is compared is the distance.
  if (has(part, 'MOVE')) return { metrics, denied, tests: [], questions: [question('PEG', part.filter(w => ['MOVE', 'CMP', 'BY', 'NUM'].includes(w.k)), { amount: numbers[0]!.n })], assumed: [] };
  const found = comparedOf(part, 'PEG_DEVIATION', 'GTE');
  return found && { metrics, denied, ...found, assumed: [] };
}
/** What one part of a condition compares, or null when a Guardian has nothing for it. `before`: what the sentence is about so far, for a part that says "it" or only the number. `idle`: money that waits is spoken of. */
function atomOf(given: Words, before: Words, idle: boolean): Atom | null {
  const MEASURES: readonly GuardianWord['k'][] = ['FIGURE', 'OUT', 'IN', 'DEVIATES', 'LOSES', 'AVAILABLE', 'OTHER', 'BETTER', 'MARKET', 'PAYS', 'WORTH'];
  const measured = has(given, ...MEASURES) || kinds(given, 'IDLE', 'REWARDS') || given.some(w => w.k === 'KIND' && w.bare), part = measured ? given : [...before.filter(w => w.k === 'FIGURE' || w.k === 'AVAILABLE' || w.k === 'KIND' && w.type === 'IDLE'), ...given];
  const about = has(part, 'KIND', 'POSITION', 'DEFI', 'PROTOCOL') ? part : [...before, ...part], own = saysOwn([...before, ...part]) || has(before, 'GUARD') || titled(part, before), denied = has(part, 'NOT'), numbers = of(part, 'NUM'), counted = numbers[0]?.n.unit;
  const pool = pooled(about), loan = borrowed(about), deposit = kinds(about, 'YIELD'), lends = lender(about);
  const start = (metrics: Metrics): Atom => ({ metrics, denied, tests: [], questions: [], assumed: ['CONDITION'], start: true });
  /** The words name a side that FloFi's starting point does not have ("when my health factor rises"), or one without its number ("goes above"): the number is asked. */
  const sided = (usual: 'UP' | 'DOWN') => has(part, 'CMP') || of(part, 'MOVE').some(w => w.way !== usual);
  /** `sure`: a bare number is at least that much ("when I have 500 USDC available"), so no side is filled in. */
  const compare = (metrics: Metrics, natural: Comparison | null = null, sure = false): Atom | null => {
    if (!numbers.length) return { metrics, denied, tests: [], questions: [question('VALUE', part, { metric: metrics[0]![1] })], assumed: [] };
    const found = comparedOf(part.filter(w => w.k !== 'MORE' || guardianChange(metrics[0]![1]) !== null), metrics[0]![1], natural);
    return found && { metrics, denied, ...found, ...sure ? { assumed: [] } : {} };
  };

  // "The best rate goes above 6%" is a level of a market; "a better rate" is more than theirs.
  const other = has(part, 'OTHER') || has(part, 'BETTER') && counted !== 'PERCENT' || has(part, 'MARKET') && counted === 'POINTS' && (has(part, 'MORE') || of(part, 'CMP').some(w => w.size));
  if (other && (has(part, 'MARKET', 'PAYS', 'MORE', 'BETTER') || figures(part, 'APY', 'RATE', 'SUPPLY_RATE'))) return marketAtom(part, [['YIELD', 'BETTER_APY']], denied);
  // "My other pool", "500 USDC more": outside of a comparison of markets these words set something apart that nobody named.
  if (has(part, 'OTHER', 'BETTER', 'EVERYWHERE') || has(part, 'MORE') && counted !== 'POINTS' && counted !== 'PERCENT') return null;
  if (figures(part, 'LOSS')) return compare([['LIQUIDITY', 'IMPERMANENT_LOSS']], 'GT');
  // "Close to leaving its range", "within 5% of leaving it": how near the edge is, which is another figure than being out.
  const near = has(part, 'NEAR', 'AWAY'), edge = figures(part, 'EDGE') || has(part, 'OUT') && (near || counted === 'PERCENT' && of(part, 'CMP').some(w => isBelow(w.comparison)));
  if (edge) return pool || own ? compare([['LIQUIDITY', 'RANGE_DISTANCE']], near ? 'LTE' : 'LT', near) : null;
  // In or out of its range is a state, with no number in it: a range of prices is another alert.
  if (has(part, 'OUT', 'IN')) {
    if (numbers.length || has(part, 'CMP') || (loan || deposit) && !pool || !(pool || own) && has([...before, ...part], 'ASSET', 'MARKET', 'KIND')) return null;
    return { metrics: [['LIQUIDITY', 'IN_RANGE']], denied: false, tests: [{ comparison: has(part, 'OUT') !== denied ? 'LT' : 'GTE', value: '1' }], questions: [], assumed: [] };
  }
  if (figures(part, 'LIQUIDATION')) {
    // "Before liquidation", "15% from liquidation": how near it is can only be asked of one's own loan.
    if (pool && !loan || !(loan || lends || own || near || counted === 'PERCENT')) return null;
    // "A liquidation alert at 1.5": the one risk figure without a unit is the health factor.
    const ratio = counted === null && !near;
    return !numbers.length && !has(part, 'CMP') ? start([['LENDING', 'LIQUIDATION_DISTANCE']]) : ratio ? compare([['LENDING', 'HEALTH_FACTOR']], 'LT') : compare([['LENDING', 'LIQUIDATION_DISTANCE']], near ? 'LTE' : 'LT', near);
  }
  if (figures(part, 'PEG') || has(part, 'DEVIATES', 'LOSES')) return pegAtom(part, before, denied);
  // What some market pays is only a Guardian's beside money that waits for one.
  if (has(part, 'MARKET', 'PAYS') && !figures(part, 'TVL', 'MARKET_LIQUIDITY') && !deposit && !loan) return idle || has(part, 'OWN') ? marketAtom(part, [['IDLE', 'BEST_APY']], denied) : null;
  // "My deposit pays less than 3%".
  if (deposit && has(part, 'PAYS') && (counted === 'PERCENT' || counted === 'POINTS')) return compare([['YIELD', 'MARKET_APY']]);
  if (figures(part, 'APY_BASE')) return own || deposit ? compare([['YIELD', 'MARKET_APY_BASE']]) : null;
  if (figures(part, 'APY_REWARD')) return own || deposit ? compare([['YIELD', 'MARKET_APY_REWARD']]) : null;
  if (figures(part, 'FEES') || kinds(part, 'REWARDS') || !measured && steps(before, 'COLLECT')) {
    if (part.some(w => w.k === 'FIGURE' && w.figure === 'FEES' && w.plain) && !own && !pool) return null;
    const metrics: Metrics = [['REWARDS', 'FEES_USD'], ['LIQUIDITY', 'FEES_USD']];
    return numbers.length || sided('UP') ? compare(metrics, 'GTE', true) : start(metrics);
  }
  if ((kinds(part, 'IDLE') || has(part, 'AVAILABLE')) && !figures(part, 'MARKET_LIQUIDITY')) {
    const metrics: Metrics = [['IDLE', counted === 'ASSET' || counted === null && has(part, 'ASSET') ? 'AVAILABLE_BALANCE' : 'AVAILABLE_USD']];
    return numbers.length || sided('UP') ? compare(metrics, 'GTE', true) : start(metrics);
  }
  if (figures(part, 'HEALTH')) return numbers.length || sided('DOWN') ? compare([['LENDING', 'HEALTH_FACTOR']], 'LT') : start([['LENDING', 'HEALTH_FACTOR']]);
  if (figures(part, 'LTV')) return compare([['LENDING', 'LTV']], 'GT');
  if (figures(part, 'BORROW_RATE')) return own || loan ? compare([['LENDING', 'BORROW_APY']]) : null;
  if (figures(part, 'SUPPLY_RATE')) return own || deposit ? compare([['YIELD', 'MARKET_APY'], ['LENDING', 'SUPPLY_APY']]) : null;
  if (figures(part, 'APY', 'RATE')) {
    if (pool && !deposit && !loan) return own ? compare([['LIQUIDITY', 'POOL_APY']]) : null;
    if (loan) return compare([['LENDING', 'BORROW_APY']]);
    // "The rate on my Aave position": it has two, and they are not the same thing to watch.
    if (figures(part, 'RATE') && !deposit && own) return { ...start([['LENDING', 'BORROW_APY'], ['YIELD', 'MARKET_APY']]), questions: [question('RATE', part.filter(w => w.k === 'FIGURE'))], assumed: [] };
    return own || deposit ? compare([['YIELD', 'MARKET_APY'], ['LENDING', 'SUPPLY_APY']]) : null;
  }
  const still = part.some(w => w.k === 'KIND' && w.bare);
  if (figures(part, 'MARKET_LIQUIDITY') || still && (lends || loan || deposit)) {
    const types: readonly GuardianType[] = deposit && !loan ? ['YIELD', 'LENDING'] : ['LENDING', 'YIELD'];
    return own || lends || loan || deposit ? compare(types.map(type => [type, 'MARKET_LIQUIDITY_USD'] as const)) : null;
  }
  if (figures(part, 'TVL') || still) return pool && (own || !still || has(about, 'ASSET')) ? compare([['LIQUIDITY', 'POOL_TVL_USD']]) : own && figures(part, 'TVL') && (deposit || lends || has(about, 'MARKET')) ? compare([['YIELD', 'MARKET_TVL_USD']]) : null;
  if (figures(part, 'COLLATERAL')) return compare([['LENDING', 'COLLATERAL_USD']]);
  // "My debt" is everything the wallet owes, which an ordinary alert compares; a Guardian compares what each position owes.
  if (figures(part, 'DEBT')) return loan || has(about, 'POSITION', 'PROTOCOL', 'NETWORK', 'DEFI') ? compare([['LENDING', 'DEBT_USD']]) : null;
  if (figures(part, 'EXPOSURE')) return kinds(about, 'STABLECOIN') || of(about, 'ASSET').some(w => w.dollar) ? compare([['STABLECOIN', 'EXPOSURE_USD']]) : null;
  // "More than 500 USDC or 1 ETH available": the word that says so stands beside the other one.
  if (idle && counted === 'ASSET' && !has(part, 'MOVE')) return compare([['IDLE', 'AVAILABLE_BALANCE']], 'GTE', true);
  // "If SOL falls below $100": a token beside a number is its price, whatever position the sentence is about.
  if (!numbers.length || !(own || pool) || of(part, 'ASSET').some(w => w.symbols.length === 1) && !has(part, 'KIND', 'POSITION', 'PROTOCOL', 'OWN')) return null;
  // "Tell me if my stablecoins fall below $0.99": the distance that is, for the person to confirm.
  const coin = kinds(about, 'STABLECOIN') && !of(about, 'ASSET').some(w => w.foreign), price = coin && counted === 'USD' ? numbers[0]!.n.value : null;
  if (price) return { metrics: [['STABLECOIN', 'PEG_DEVIATION']], denied, tests: [], questions: [question('PEG', part.filter(w => ['MOVE', 'CMP', 'NUM'].includes(w.k)), { amount: distanceFromPeg(price) })], assumed: [] };
  // "A stablecoin Guardian at 1%", "a Yield Guardian at 3 points": the one figure of the kind in that unit.
  if (coin && counted === 'PERCENT') return compare([['STABLECOIN', 'PEG_DEVIATION']], 'GT');
  if (deposit && counted === 'POINTS' && !has(part, 'MOVE')) return marketAtom(part, [['YIELD', 'BETTER_APY']], denied);
  if (pool) return compare([['LIQUIDITY', 'POSITION_USD']]);
  if (figures(part, 'VALUE') || has(part, 'WORTH')) return null;
  if (loan && counted === 'USD') return compare([['LENDING', 'DEBT_USD']]);
  return (loan || lends) && counted === null ? compare([['LENDING', 'HEALTH_FACTOR']], 'LT') : null;
}
/** How far a price is from $1, in percent, exactly. */
const distanceFromPeg = (price: string): GuardianAmount => { const value = shiftedDecimal((compareDecimals(price, '1') === 1 ? subtractDecimals(price, '1') : subtractDecimals('1', price)) ?? '0', 2); return { value, readings: [value], unit: 'PERCENT', symbol: null }; };

// ── A whole condition ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
type Node = GuardianExpression['root'];
/** One comparison of the condition, the time it has to last by itself, and where it was said. */
type Part = { readonly atom: Atom; readonly minutes: number | null; readonly place: Place };
type Condition = { readonly parts: readonly Part[]; readonly op: 'AND' | 'OR'; /** What lasts as a whole. */ readonly minutes: number | null; readonly windows: readonly Node[]; readonly every: number | null;
  readonly questions: readonly GuardianQuestion[]; readonly assumed: readonly GuardianAssumed[] };
/** Days and hours, when they were said in one way only. */
function windowOf(words: Words): { readonly nodes: readonly Node[]; readonly questions: readonly GuardianQuestion[] } {
  const whens = of(words, 'WHEN'), items = whens.flatMap(w => w.items), [item] = items, two = () => ({ nodes: [], questions: [question('TIMES', whens)] });
  if (!item) return { nodes: [], questions: [] };
  // "On weekdays and on Saturdays" is one list of days; hours beside other hours are asked.
  const days = items.length > 1 && items.every(part => !part.hours && !part.not && !part.open && part.join !== 'MIXED') ? distinct(items.flatMap(part => part.days ?? [])).slice().sort((a, b) => a - b) : null;
  if (whens.some(w => w.unclear) || items.length > 1 && !days || item.open || !days && !item.hours && item.days?.length === 7) return two();
  const node: Node = { op: 'DURING', id: 'w', weekdays: [...days ?? item.days ?? [1, 2, 3, 4, 5, 6, 7]], from: item.hours?.from ?? '00:00', to: item.hours?.to ?? '24:00' };
  return { nodes: [item.not ? { op: 'NOT', id: 'n', node } : node], questions: [] };
}
/** Whether a part compares or states something by itself. "USDC or", before "USDT loses its peg", only names one more thing the next part is about. */
const states = (part: Words) => has(part, 'NUM', 'OUT', 'IN', 'DEVIATES', 'LOSES', 'NEAR', 'BETTER', 'AVAILABLE') || figures(part, 'PEG', 'LIQUIDATION', 'FEES', 'LOSS') || kinds(part, 'IDLE', 'REWARDS') || has(part, 'FIGURE', 'PAYS') && has(part, 'MOVE', 'CMP', 'REACH', 'MORE');
type Segment = { join: 'AND' | 'OR' | 'LIST' | null; readonly words: GuardianWord[]; readonly times: GuardianWord[] };
/** Whether FloFi already asked what a time after "or" is about, and it is about its own side only. */
const settled = (words: Words) => of(words, 'OR').some(w => w.apart);
/** The stretches between "and", "or" and commas, each with its times apart. */
function segmentsOf(words: Words): readonly Segment[] {
  const out: Segment[] = [{ join: null, words: [], times: [] }];
  for (const w of words) {
    if (w.k === 'IF') continue;
    const last = out.at(-1)!, join = w.k === 'AND' || w.k === 'OR' ? w.k : w.k === 'COMMA' || w.k === 'STOP' ? 'LIST' as const : null;
    if (!join) (TIMES.has(w.k) ? last.times : last.words).push(w); else if (last.words.length || last.times.length) out.push({ join, words: [], times: [] }); else if (join !== 'LIST' && last.join) last.join = join;
  }
  return out.filter(segment => segment.words.length || segment.times.length);
}
/** The comparisons of a list. A thing named before one is one more it is about, and a figure named before one shares its number ("the TVL or the fees fall 20%"). */
function comparisonsOf(segments: readonly Segment[]): readonly Segment[] {
  const out: Segment[] = [];
  let names: Segment[] = [];
  for (const segment of segments) {
    if (!states(segment.words)) { names.push(segment); continue; }
    const shares = names.filter(name => has(name.words, 'FIGURE')), others = names.filter(name => !shares.includes(name)), join = names[0]?.join ?? segment.join, said = segment.words.filter(w => ['NUM', 'CMP', 'MOVE', 'BY', 'TO', 'REACH', 'MORE'].includes(w.k));
    if (has(segment.words, 'FIGURE')) for (const name of shares) out.push({ join: name.join, words: [...name.words, ...said], times: name.times }); else others.push(...shares);
    out.push({ join: shares.length && has(segment.words, 'FIGURE') ? segment.join : join, words: [...others.flatMap(name => name.words), ...segment.words], times: [...others.flatMap(name => name.times), ...segment.times] });
    names = [];
  }
  const last = out.at(-1);
  if (last) for (const name of names) { last.words.push(...name.words); last.times.push(...name.times); }
  return out;
}
const lasts = (time: { readonly minutes: number | null }) => time.minutes !== null && time.minutes >= 5 && time.minutes <= EXPRESSION_LIMITS.sustainedMinutes;
/** One stretch of condition ("A and B for two hours, only on weekdays"), or null when a part of it is nothing a Guardian watches. `outside`: times said elsewhere in the sentence, of all of it. */
function conditionOf(words: Words, before: Words, idle: boolean, outside: Words = []): Condition | null {
  const segments = segmentsOf(words), compared = comparisonsOf(segments.filter(segment => segment.words.length)), apart = [...segments.filter(segment => !segment.words.length).flatMap(segment => segment.times), ...outside];
  if (!compared.length) return null;
  const joins = distinct(compared.slice(1).flatMap(({ join }) => join === 'AND' || join === 'OR' ? [join] : [])), questions: GuardianQuestion[] = [], assumed: GuardianAssumed[] = [], parts: Part[] = [];
  let about = before;
  for (const segment of compared) {
    const atom = atomOf(segment.words, about, idle), held = of(segment.times, 'HOLD', 'TIME'), [span] = of(segment.times, 'SPAN');
    if (!atom || held.length + (span ? 1 : 0) > 1) return null;
    // Out of range "over 2 hours" lasts. A figure that falls 20% "in 24 hours" is measured over a window, and FloFi keeps only its first check.
    const moved = atom.tests.some(test => test.change) || atom.questions.some(item => item.code === 'POINTS' || item.code === 'LEVEL'), time = held[0] ?? (moved ? undefined : span);
    if (span && moved) questions.push(question('WINDOW', [span]));
    if (time && !lasts(time)) questions.push(question('TIME', [time]));
    parts.push({ atom, minutes: time?.minutes ?? null, place: spanOf(segment.words) });
    about = [...before.filter(w => ['OWN', 'POSITION', 'DEFI', 'WALLET', 'PROTOCOL', 'KIND', 'ASSET', 'WATCH', 'GUARD', 'RECIPE'].includes(w.k)), ...segment.words];
  }
  // "When my pool leaves its range and when my health factor falls": two events to be told of, so of two kinds they are two Guardians, and of one kind it is asked.
  const events = joins[0] === 'AND' && has(words, 'IF'), apartKinds = events && !(parts[0]?.atom.metrics ?? []).some(([type]) => parts.every(part => part.atom.metrics.some(([kind]) => kind === type)));
  const op = apartKinds ? 'OR' as const : joins[0] ?? 'AND';
  // "A and B or C", or only a comma between two: what goes with what is the person's to say.
  if (joins.length > 1 || parts.length > 1 && (!joins.length || events && !apartKinds)) questions.push(question('GROUPING', words));
  const every = of([...compared.flatMap(segment => segment.times), ...apart], 'EVERY'), window = windowOf([...compared.flatMap(segment => segment.times), ...apart]), whole = of(apart, 'HOLD', 'TIME', 'SPAN'), last = parts.at(-1)!;
  if (whole.length > 1 || every.length > 1) return null;
  if (whole[0] && !lasts(whole[0])) questions.push(question('TIME', whole));
  // "A and B for two hours": both, for the two hours, and shown so. After "or" the first one would have to wait too, so it is asked.
  const trailing = parts.length > 1 && last.minutes !== null && parts.slice(0, -1).every(part => part.minutes === null);
  if (trailing && op === 'OR' && !settled(words) && !apartKinds) questions.push(question('HOLD', of(compared.at(-1)!.times, 'HOLD', 'TIME', 'SPAN')));
  if (trailing && op === 'AND') { parts[parts.length - 1] = { ...last, minutes: null }; assumed.push('HOLD'); }
  return { parts, op, minutes: whole[0]?.minutes ?? (trailing && op === 'AND' ? last.minutes : null), windows: window.nodes, every: every[0]?.minutes ?? null, questions: [...questions, ...window.questions], assumed };
}

/** Where a figure named without a number starts from, and for how long, by FloFi's own starting points. */
function startOf(type: GuardianType, metric: GuardianMetric): { readonly leaf: GuardianPredicate; readonly minutes: number | null } | null {
  for (const preset of [guardianPreset(type, { aave: metric === 'HEALTH_FACTOR' }), guardianPreset('REWARDS')]) {
    const leaf = leavesOf(preset.expression.root).find(item => item.metric === metric);
    if (leaf) return { leaf, minutes: nodesOf(preset.expression.root).flatMap(node => node.op === 'SUSTAINED' ? [node.minutes] : [])[0] ?? null };
  }
  return null;
}
const CHECKS = [60, 30, 15, 10, 5] as const;
const shortestHold = (root: Node): number => Math.min(...nodesOf(root).flatMap(node => node.op === 'SUSTAINED' ? [node.minutes] : []), Infinity);
/** How often to check: the kind's own interval, or more often when a time is too short for it, so a sustained condition is seen more than once. */
const intervalOf = (type: GuardianType, root: Node): number => { const usual = guardianPreset(type).expression.checkEveryMinutes, shortest = shortestHold(root); return CHECKS.find(minutes => minutes <= usual && minutes <= shortest / 2) ?? 5; };
/** Ids in reading order, so the same words always give the same expression. */
function numbered(root: Node): Node {
  const count = new Map<string, number>(), next = (prefix: string) => { const n = (count.get(prefix) ?? 0) + 1; count.set(prefix, n); return `${prefix}${n}`; };
  const walk = (node: Node): Node => node.op === 'IS' ? { ...node, id: next('c') } : node.op === 'DURING' ? { ...node, id: next('w') } : node.op === 'AND' || node.op === 'OR' ? { op: node.op, id: next(node.op === 'AND' ? 'a' : 'o'), nodes: node.nodes.map(walk) }
    : node.op === 'NOT' ? { op: 'NOT', id: next('n'), node: walk(node.node) } : node.op === 'SUSTAINED' ? { op: 'SUSTAINED', id: next('s'), minutes: node.minutes, node: walk(node.node) } : node;
  return walk(root);
}
const group = (op: 'AND' | 'OR', nodes: readonly Node[]): Node | null => { const flat = nodes.flatMap(node => node.op === op ? node.nodes : [node]); return flat.length > 1 ? { op, id: 'g', nodes: flat } : flat[0] ?? null; };
const lasting = (node: Node, minutes: number | null): Node => minutes === null ? node : { op: 'SUSTAINED', id: 's', minutes, node: node.op === 'SUSTAINED' ? node.node : node };
/** "When I have idle USDC": nothing is compared, so the whole of FloFi's starting point is meant and not one figure of it. */
const startsWhole = (type: GuardianType, { parts, minutes }: Condition): boolean => type === 'IDLE' && parts.length === 1 && Boolean(parts[0]!.atom.start) && minutes === null && parts[0]!.minutes === null;
type Built = { readonly expression: GuardianExpression | null; readonly questions: readonly GuardianQuestion[] };
/** The conditions as the one expression of a kind of Guardian: only the parts that kind states, each exactly as it was said. */
function builtOf(type: GuardianType, conditions: readonly Condition[]): Built {
  const nodes = conditions.flatMap(condition => {
    // How long FloFi's own starting points last, when the person said no time: of the whole condition, as theirs would be.
    let usualTime: number | null = null;
    const parts = condition.parts.flatMap(({ atom, minutes }) => {
      const metric = atom.metrics.find(([kind]) => kind === type)?.[1];
      if (!metric) return [];
      const start = atom.start ? startOf(type, metric) : null; usualTime = Math.max(usualTime ?? 0, start?.minutes ?? 0) || null;
      const is = (test: Test): Node => ({ op: 'IS', id: 'c', metric, ...test }), said = start ? { ...start.leaf, ...atom.market ? { market: atom.market } : {} } : group('OR', atom.tests.map(is));
      return said ? [lasting(atom.denied ? { op: 'NOT', id: 'n', node: said } : said, minutes)] : [];
    });
    // "When I have idle USDC" starts from the whole of FloFi's starting point: waiting money and somewhere that pays for it.
    const alone = startsWhole(type, condition) ? guardianPreset(type).expression.root : null, all = alone ?? group(condition.op, parts);
    return all ? [group('AND', [lasting(all, condition.minutes ?? (alone || condition.parts.some(part => part.minutes !== null) ? null : usualTime)), ...condition.windows])!] : [];
  });
  const root = group('OR', nodes);
  if (!root) return { expression: null, questions: [] };
  // Without a time of the person's, the kind's own interval; theirs may need a shorter one.
  const every = conditions.find(condition => condition.every !== null)?.every, timed = conditions.some(condition => condition.minutes !== null || condition.parts.some(part => part.minutes !== null));
  const read = readGuardianExpression({ version: 1, root: numbered(root), checkEveryMinutes: every ?? (timed ? intervalOf(type, root) : guardianPreset(type).expression.checkEveryMinutes) }, type);
  return read.ok ? { expression: read.expression, questions: [] } : { expression: null, questions: [refusalOf(read.code, type, conditions)] };
}
/** The question behind a refusal of the closed reader: a number the figure cannot reach, a time the checks cannot see, or more comparisons than one Guardian takes. */
function refusalOf(code: string, type: GuardianType, conditions: readonly Condition[]): GuardianQuestion {
  const parts = conditions.flatMap(condition => condition.parts), metricOf = (part: Part) => part.atom.metrics.find(([kind]) => kind === type)?.[1];
  const reads = (metric: GuardianMetric, test: Test) => readGuardianExpression({ version: 1, root: { op: 'IS', id: 'c1', metric, ...test }, checkEveryMinutes: 15 }, type).ok;
  const wrong = parts.find(part => { const metric = metricOf(part); return metric && !part.atom.tests.every(test => reads(metric, test)); }), [at, end] = (wrong ?? parts[0])?.place ?? [0, 0];
  return code === 'CONDITION_THRESHOLD_INVALID' && wrong ? { code: 'VALUE', metric: metricOf(wrong)!, at, end } : { code: code === 'CONDITION_TOO_COMPLEX' ? 'TOO_MANY' : 'TIME', at, end };
}

// ── Where, what to prepare, and how to tell ──────────────────────────────────────────────────────────────────────────────────────────────
/** Where to look, for one kind of Guardian. A coin is watched wherever it is, so a protocol beside it is not a filter; an Aave position is no pool, and the two assets of a pair are a pool's. */
function whereOf(words: Words, type: GuardianType | null): GuardianWhere {
  const protocols = distinct(of(words, 'PROTOCOL').map(w => w.name)).filter(name => type === null || GUARDIAN_TARGET[type] !== 'ASSET' && (type === 'REWARDS' || LENDERS.has(name) === (type !== 'LIQUIDITY'))), wallets = of(words, 'WALLET');
  const pools = type === null || type === 'LIQUIDITY' || type === 'REWARDS', assets = distinct(words.flatMap(w => w.k === 'ASSET' ? w.symbols.length === 2 && !pools ? [] : w.symbols : w.k === 'NUM' && w.n.unit === 'ASSET' && w.n.symbol ? [w.n.symbol] : []));
  // "Any USDC market" is about the markets, and says nothing of how many positions.
  const every = words.some((w, i) => w.k === 'DEFI' || w.k === 'ALL' && words.slice(i + 1).find(item => !['ASSET', 'NETWORK', 'PROTOCOL', 'OTHER'].includes(item.k))?.k !== 'MARKET');
  return { all: every || namesMany(words), wallets: wallets.some(w => w.many) ? 'ALL' : null, protocols,
    networks: distinct(of(words, 'NETWORK').flatMap(w => w.networks)).slice().sort(), assets };
}
/** Whether every protocol that was named is one without a health factor. */
const elsewhere = ({ protocols }: GuardianWhere): boolean => protocols.length > 0 && !protocols.includes('Aave V3');
/** "My pools", "my positions": every one of them. The name of a Guardian ("a rewards Guardian") is no such plural. */
export const namesMany = (words: Words): boolean => words.some((w, i) => w.k === 'POSITION' && w.many || w.k === 'KIND' && w.many && (w.deposit || ['LENDING', 'LIQUIDITY', 'STABLECOIN'].includes(w.type))
  && ![words[i - 1], words[i + 1]].some(item => item?.k === 'GUARD' || item?.k === 'ALERTS'));
type Prepared = { readonly recipe: GuardianRecipe | null; readonly questions: readonly GuardianQuestion[]; readonly assumed: readonly GuardianAssumed[] };
/** The coin to convert into, by its address on each network that has it: only the issuers' own USDC and USDT. */
const coinsNamed = (symbol: string, networks: readonly string[]): Readonly<Record<string, string>> => Object.fromEntries([...CANONICAL_STABLECOINS].flatMap(([id, coin]) => {
  const cut = id.lastIndexOf(':'), network = networkIdentity(id.slice(0, cut))?.key;
  return coin.asset === symbol && network && (!networks.length || networks.includes(network)) ? [[network, `${network}:${id.slice(cut + 1)}`]] : [];
}));
/** What to prepare, from the words after "prepare". Its choices are the person's; what they left open is asked, or filled in with what changes least and marked. */
/** Sending the fees on is only said in the closed fields of a call or on a card: these words never ask it. */
type WordedRecipe = Exclude<GuardianRecipe['kind'], 'COLLECT_BRIDGE'>;
function preparedOf(words: Words, type: GuardianType, where: GuardianWhere): Prepared {
  const allowed = GUARDIAN_RECIPES[type].filter((kind): kind is WordedRecipe => kind !== 'COLLECT_BRIDGE'), said = of(words, 'RECIPE').filter(w => w.recipe !== 'FIX'), names = distinct(said.map(w => w.recipe as WordedRecipe)), assumed: GuardianAssumed[] = [], questions: GuardianQuestion[] = [];
  const kind = names.length === 1 && allowed.includes(names[0]!) ? names[0]! : !names.length && allowed.length === 1 ? allowed[0]! : null, anchor = said.length ? said : of(words, 'PREPARE'), numbers = of(words, 'NUM'), [limit] = of(words, 'SLIPPAGE');
  const done = (recipe: GuardianRecipe | null): Prepared => ({ recipe: questions.length ? null : recipe, questions, assumed });
  if (!kind) return { recipe: null, questions: [question('RECIPE', anchor, { recipes: allowed })], assumed: [] };
  if (!names.length) assumed.push('RECIPE');
  // "Prepare a repayment of 500 USDC", "withdraw 50%": a recipe holds no amount, and one that was said is not dropped in silence.
  const goal = kind === 'REPAY' || kind === 'ADD_COLLATERAL', keeps = kind === 'REBALANCE' || kind === 'SUPPLY' && has(words, 'KEEP'), sized = ({ n }: (typeof numbers)[number]) => goal ? n.unit === 'ASSET' || n.unit === 'USD' : !keeps;
  const [number, second] = numbers.filter(w => !sized(w)), amount = numbers.find(sized);
  if (amount) questions.push(question('AMOUNT', [amount], { amount: amount.n }));
  const slippage = (): number => { if (limit?.bps === null) questions.push(question('SLIPPAGE', [limit])); if (!limit) assumed.push('SLIPPAGE'); return limit?.bps ?? DEFAULT_SLIPPAGE_BPS; };
  switch (kind) {
    case 'REPAY': case 'ADD_COLLATERAL': {
      const metric = figures(words, 'LTV') || number?.n.unit === 'PERCENT' ? 'LTV' as const : 'HEALTH_FACTOR' as const, value = number?.n.value, fits = value && (number.n.unit === null && !figures(words, 'LTV') || number.n.unit === 'PERCENT' && !figures(words, 'HEALTH'));
      // A health factor of 1 is the liquidation itself.
      const reachable = fits && (metric === 'LTV' ? compareDecimals(value, '0') === 1 && compareDecimals(value, '99') !== 1 : compareDecimals(value, '1') === 1 && compareDecimals(value, '100') !== 1);
      const known = metric === 'LTV' || !elsewhere(where);
      if (!reachable || second || !known) questions.push(question('TARGET', number ? [number] : anchor, { ...number ? { amount: number.n } : {}, ...elsewhere(where) ? { metric: 'LTV' as const } : {} }));
      return done(reachable ? { kind, target: { metric, value } } : null);
    }
    case 'ALLOCATE': return done({ kind, slippageBps: slippage() });
    case 'REBALANCE': {
      const value = number?.n.value ?? null, width = value !== null && number!.n.unit === 'PERCENT' && has(words, 'EACHSIDE') && compareDecimals(value, '0') === 1 && compareDecimals(value, '90') !== 1 && (value.split('.')[1]?.length ?? 0) <= 2;
      // "A 10% range": ten on each side of the price, or ten in all.
      if (number && (!width || second)) questions.push(question('WIDTH', [number], { amount: number.n }));
      if (!number && !has(words, 'SAMEWIDTH')) assumed.push('RANGE');
      return done({ kind, range: width ? { kind: 'PERCENT', percent: value! } : { kind: 'KEEP_WIDTH' }, slippageBps: slippage() });
    }
    case 'CONVERT': {
      const target = of(words.slice(words.findLastIndex(w => w.k === 'TO') + 1), 'ASSET').flatMap(w => w.symbols).filter(symbol => !where.assets.includes(symbol)), to = target.length === 1 ? coinsNamed(target[0]!, where.networks) : {};
      if (!Object.keys(to).length) questions.push(question('CONVERT_TO', anchor));
      return done({ kind, to, slippageBps: slippage() });
    }
    case 'SUPPLY': {
      const kept = has(words, 'KEEP') && number?.n.value && (number.n.unit === 'ASSET' || number.n.unit === null) ? number.n.value : '0';
      if (!has(words, 'KEEP')) assumed.push('KEEP');
      return done({ kind, keep: kept });
    }
    case 'WITHDRAW': case 'COLLECT': case 'EXIT': case 'MIGRATE': return done({ kind });
  }
}

// ── A whole request ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
type Regions = { /** Before the first "if": who is told and what is watched. */ readonly lead: Words;
  /** What has to be true, one list for each time it was asked for ("notify me if ... and tell me if ..."). */ readonly conditions: readonly Words[];
  /** From "prepare" on, wherever it stands. */ readonly steps: Words; /** Days, hours, intervals and "after two hours" said outside of the conditions. */ readonly times: Words; readonly recovery: boolean };
/** What a verdict is followed by: how to tell, and what to prepare. None of these can be part of a comparison. */
const OUTCOMES: ReadonlySet<GuardianWord['k']> = new Set(['TELL', 'PREPARE', 'RECIPE', 'QUIET', 'SHOW']);
/** "After two hours out of range": a condition without an "if". */
const holdsAt = (words: Words, i: number): boolean => { const w = words[i], next = words[i + 1]?.k; return w?.k === 'HOLD' && w.after === true && (next === 'OUT' || next === 'LOSES' || next === 'DEVIATES' || next === 'NEAR'); };
/** Whether something has to be true first. */
export const conditional = (words: Words): boolean => has(words, 'IF') || words.some((_, i) => holdsAt(words, i));
function regionsOf(words: Words): Regions {
  const lead: GuardianWord[] = [], steps: GuardianWord[] = [], times: GuardianWord[] = [], conditions: GuardianWord[][] = [];
  let into: 'LEAD' | 'IF' | 'OUT' | 'STEPS' = 'LEAD', recovery = false;
  words.forEach((w, i) => {
    if (w.k === 'IF') {
      const until = words.findIndex((item, at) => at > i && (item.k === 'IF' || OUTCOMES.has(item.k))), next = words.slice(i + 1, until < 0 ? undefined : until), back = next.find(item => !['THIS', 'OWN', 'POSITION', 'KIND'].includes(item.k));
      // "... when it goes out of range and when it comes back": the second is the end of the first, not another condition.
      if (back?.k === 'RECOVER' || conditions.some(item => has(item, 'OUT')) && has(next, 'IN', 'RECOVER') && !has(next, 'NUM')) { recovery = true; into = 'OUT'; return; }
      if (into === 'IF') conditions.at(-1)!.push(w); else conditions.push([]);
      into = 'IF'; return;
    }
    if (into !== 'IF' && holdsAt(words, i)) { conditions.push([w]); into = 'IF'; return; }
    if (into !== 'IF' && ['WHEN', 'EVERY'].includes(w.k) || w.k === 'HOLD' && w.after && into !== 'IF') { times.push(w); return; }
    // "Prepare a repayment when it falls below 1.3, until it is 1.8": how far the step goes, said after the condition.
    if (w.k === 'PREPARE' || w.k === 'RECIPE' || w.k === 'UNTIL' && steps.length) into = 'STEPS'; else if (w.k === 'TELL' || w.k === 'QUIET') { if (into !== 'LEAD') into = 'OUT'; } else if (into === 'IF' && OUTCOMES.has(w.k)) into = 'OUT';
    (into === 'LEAD' ? lead : into === 'IF' ? conditions.at(-1)! : into === 'STEPS' ? steps : []).push(w);
  });
  // "Tell me when one of them needs attention" names nothing to compare: FloFi's starting point does.
  return { lead, conditions: conditions.filter(item => !has(item, 'ATTENTION') || states(item)), steps, times, recovery };
}
/** The kind a Guardian is called by: "Yield Guardian", "Guardian de rendimento", "liquidation alert". Null when two are named. */
function calledOf(words: Words): GuardianType | null {
  const named = distinct(words.flatMap((w, i) => w.k === 'GUARD' || w.k === 'ALERTS' ? [words[i - 1], words[i + 1]].flatMap(item => item?.k === 'KIND' ? [item.type] : []).slice(0, 1) : []));
  return named.length === 1 ? named[0]! : null;
}
/** "Monitor my pool and tell me if my health factor falls below 1.5": the pool is asked for too, unless it states what is compared. A deposit is part of a loan, so it names no other kind. */
function besides(lead: Words, compared: readonly GuardianType[]): readonly GuardianType[] {
  if (!has(lead, 'WATCH') || kinds(lead, 'YIELD')) return [];
  const watched = distinct([...of(lead, 'KIND').map(w => w.type), ...of(lead, 'PROTOCOL').map((w): GuardianType => LENDERS.has(w.name) ? 'LENDING' : 'LIQUIDITY')]);
  return watched.some(type => compared.includes(type)) ? [] : watched;
}
/** The kinds of position the words name, when no comparison says it: a kind by its name first, then what a protocol holds. "Positions" by themselves are loans and pools. */
function kindsOf(words: Words): readonly GuardianType[] {
  const named = distinct(of(words, 'KIND').map(w => w.type)), figure = words.flatMap(w => w.k === 'FIGURE' ? TYPE_OF[w.figure] ?? [] : []);
  // "My Aave position and my SOL/USDC pool" are two.
  if (named.length) return distinct([...has(words, 'POSITION') && lender(words) ? ['LENDING' as const] : [], ...named]);
  if (figure.length) return distinct(figure);
  if (has(words, 'OUT', 'IN') || of(words, 'ASSET').some(w => w.symbols.length === 2)) return ['LIQUIDITY'];
  if (has(words, 'AVAILABLE')) return ['IDLE'];
  const held: readonly GuardianType[] = [...lender(words) ? ['LENDING' as const] : [], ...pooled(words) ? ['LIQUIDITY' as const] : []];
  return held.length ? held : has(words, 'POSITION', 'DEFI') ? ['LENDING', 'LIQUIDITY'] : [];
}
const TYPE_OF: Readonly<Partial<Record<Figure, readonly GuardianType[]>>> = { HEALTH: ['LENDING'], LTV: ['LENDING'], LIQUIDATION: ['LENDING'], COLLATERAL: ['LENDING'], DEBT: ['LENDING'], BORROW_RATE: ['LENDING'],
  SUPPLY_RATE: ['YIELD'], APY: ['YIELD'], APY_BASE: ['YIELD'], APY_REWARD: ['YIELD'], FEES: ['REWARDS'], PEG: ['STABLECOIN'], EXPOSURE: ['STABLECOIN'], EDGE: ['LIQUIDITY'] };
/** Words of a request that are its verbs and names, never part of what is compared. */
const FRAME: ReadonlySet<GuardianWord['k']> = new Set(['CREATE', 'WANT', 'MAKE', 'ENABLE', 'WATCH', 'GUARD', 'ALERTS', 'LEVEL', 'TELL', 'QUIET', 'INDEF', 'ONLY', 'SHOW', 'ASK', 'ONE', 'ATTENTION', 'THIS', 'EDIT', 'TO', 'ACTIVE']);
/**
 * The conditions of a request. Without an "if" they may still be in what is watched ("monitor my loans for liquidation", "a Guardian with a health factor below 1.5"); a figure named there with no number is
 * FloFi's starting point or a question. Null: something is compared that no Guardian watches. Empty: nothing is.
 */
function conditionsOf(words: Words, { lead, conditions, steps: next, times }: Regions): readonly Condition[] | null {
  const idle = has(words, 'AVAILABLE') || kinds(words, 'IDLE'), around = [...lead, ...next, ...of(words, 'RECOVER')], out: Condition[] = [];
  for (const item of conditions) { const condition = conditionOf(item, around, idle, times); if (!condition) return null; out.push(condition); }
  if (out.length) return out;
  const said = lead.filter(w => !FRAME.has(w.k) && w.k !== 'AND' && w.k !== 'OR' || w.k === 'AND' && of(lead, 'NUM').length > 1 || w.k === 'OR' && of(lead, 'NUM').length > 1), measured = of(said, 'FIGURE');
  if (states(said)) { const condition = conditionOf(said, lead, idle, times); return condition && [condition]; }
  // "Monitor the interest rate on my loan": of one figure, its number is asked. Of a rate or of several figures, the kind's own starting point says more.
  if (measured.length !== 1 || figures(measured, 'APY', 'SUPPLY_RATE', 'EXPOSURE')) return [];
  const atom = atomOf(said, lead, idle), place = spanOf(measured);
  return atom && [{ parts: [{ atom, minutes: null, place }], op: 'AND', minutes: null, windows: [], every: of(times, 'EVERY')[0]?.minutes ?? null, questions: [], assumed: [] }];
}
/** A request read once: the kinds it names, and what it says of each. */
export type GuardianRequest = { readonly types: readonly GuardianType[]; readonly said: (type: GuardianType | null) => GuardianSaid };
/** What a request to create a Guardian says, or null when it is no such request. `types`: read it as one of these only. `now`: a step to prepare at once, which waits for no condition. */
export function guardianRequest({ words }: GuardianText, types: readonly GuardianType[] = [], now = false): GuardianRequest | null {
  const regions = regionsOf(words), conditions = now ? [] : conditionsOf(words, regions), { lead, steps: next, times } = regions;
  // Every word has its part in what is created. One that has none asks for something else: "today", "monitor it for two hours", "500 USDC of my wallet", "my other pools". And a "not" before the
  // condition is said of the request ("do not create a liquidation Guardian at 1.4"), never of what is compared.
  const compared = !regions.conditions.length && Boolean(conditions?.length), frame = compared ? [] : lead;
  if (!conditions || has(words, 'DAYS') || has([...lead, ...next], 'NOT') || has([...frame, ...next], 'HOLD', 'TIME', 'SPAN') || has(frame, 'NUM', 'CMP', 'BY', 'OTHER', 'MORE', 'BETTER', 'PAYS', 'EVERYWHERE') || has(next, 'OTHER', 'BETTER') && !steps(next, 'MIGRATE')) return null;
  const parts = conditions.flatMap(condition => condition.parts), into = next.findLastIndex(w => w.k === 'TO'), called = calledOf(words);
  // Which other markets count, how far a step goes and into which coin are no places to look.
  const taken = new Set<GuardianWord>([...parts.flatMap(part => part.atom.taken ?? []), ...next.filter((w, i) => w.k === 'NUM' || w.k === 'FIGURE' || w.k === 'ASSET' && into >= 0 && i > into)]), about = words.filter(w => !taken.has(w));
  const each = parts.map(part => distinct(part.atom.metrics.map(([type]) => type))), common = (each[0] ?? []).filter(type => each.every(list => list.includes(type))), recipes = distinct(of(next, 'RECIPE').flatMap(w => w.recipe === 'FIX' ? [] : [w.recipe]));
  // Two results asked for apart, or joined by "or", are two Guardians when they are of two kinds; with "and" nothing holds both.
  const several = conditions.some(condition => condition.op === 'AND' && distinct(condition.parts.map(part => part.atom.metrics[0]![0])).length > 1 && !common.length), named = kindsOf(about.filter(w => !FRAME.has(w.k) || w.k === 'WATCH'));
  const compares: readonly GuardianType[] = !parts.length ? called ? [called] : named.length ? named : recipes.length === 1 ? GUARDIAN_TYPES.filter(type => GUARDIAN_RECIPES[type].includes(recipes[0]!)).slice(0, 1) : []
    : called && common.includes(called) ? [called] : common.length ? [common[0]!] : several ? [each[0]![0]!] : distinct(each.map(list => list[0]!));
  const found = parts.length && !types.length ? distinct([...besides(lead, each.flat()), ...compares]) : compares;
  const chosen = types.length ? found.filter(type => types.includes(type)) : found, kindsRead = chosen.length ? chosen : types.length && !parts.length ? types : found;
  const told: GuardianMode = has(words, 'QUIET') || !has(words, 'TELL') && words.some((w, i) => w.k === 'ONLY' && (words[i + 1]?.k === 'WATCH' || words[i - 1]?.k === 'WATCH')) ? 'MONITOR' : 'NOTIFY', [cool] = of(words, 'COOL');
  const said = (type: GuardianType | null): GuardianSaid => {
    // "... prepare a repayment, and notify me when my pool goes out of range": a step is of the kind that has it.
    const prepares = next.length > 0 && (type === null || found.length < 2 || !recipes.length || recipes.some(name => GUARDIAN_RECIPES[type].includes(name))), mode: GuardianMode = prepares ? 'PREPARE' : told;
    const scope = whereOf(about, type), missing: GuardianQuestion[] = [], assumed: GuardianAssumed[] = mode === 'NOTIFY' && !has(words, 'TELL') ? ['MODE'] : [];
    const base = { type, mode, scope, cooldownMinutes: cool?.minutes ?? null, recovery: regions.recovery ? true : null, change: null };
    if (type === null) return { ...base, expression: null, recipe: null, missing: kindsRead.length ? [] : [question('TYPE', about.length ? about : words)], preset: false, assumed };
    const own = conditions.filter(condition => condition.parts.some(part => part.atom.metrics.some(([kind]) => kind === type))), atoms = own.flatMap(condition => condition.parts).filter(part => part.atom.metrics.some(([kind]) => kind === type)).map(part => part.atom);
    if (several) missing.push(question('ONE_KIND', conditions.flatMap(condition => condition.parts).map(part => ({ k: 'ODD', at: part.place[0], end: part.place[1] }))));
    if (called && parts.length && called !== type && !parts.some(part => part.atom.metrics.some(([kind]) => kind === called))) missing.push(question('ONE_KIND', words.filter(w => w.k === 'KIND')));
    missing.push(...own.flatMap(condition => condition.questions), ...atoms.flatMap(atom => atom.questions));
    for (const item of [...own.flatMap(condition => condition.assumed), ...atoms.flatMap(atom => atom.assumed), ...own.some(condition => startsWhole(type, condition)) ? ['MARKETS' as const] : []]) if (!assumed.includes(item)) assumed.push(item);
    let expression: GuardianExpression | null = null;
    if (!own.length && !now) {
      // Nothing is compared: the kind's own starting point, as one the person reviews.
      const start = guardianPreset(type, { aave: scope.protocols.length === 1 && scope.protocols[0] === 'Aave V3' }).expression, [every] = of(times, 'EVERY'), window = windowOf(times);
      const checked = readGuardianExpression({ version: 1, root: numbered(group('AND', [start.root, ...window.nodes])!), checkEveryMinutes: every?.minutes ?? start.checkEveryMinutes }, type);
      missing.push(...window.questions, ...checked.ok ? [] : [question('TIME', every ? [every] : words)]); expression = checked.ok ? checked.expression : null;
      assumed.push('CONDITION', ...leavesOf(start.root).some(leaf => leaf.market) ? ['MARKETS' as const] : []);
    } else if (own.length && !missing.length) { const built = builtOf(type, own); missing.push(...built.questions); expression = built.expression; if (expression && leavesOf(expression.root).length > GUARDIAN_LIMITS.predicates) missing.push(question('TOO_MANY', words)); }
    // Only Aave states a health factor, so the number of one is no threshold for a loan somewhere else.
    if (type === 'LENDING' && elsewhere(scope)) for (const { atom, place: [at, end] } of own.flatMap(condition => condition.parts)) if (atom.metrics.some(([, metric]) => metric === 'HEALTH_FACTOR')) missing.push({ code: 'NOT_STATED', metric: 'HEALTH_FACTOR', metrics: ['LIQUIDATION_DISTANCE', 'LTV'], at, end });
    // One Guardian counts one asset: "500 USDC or 1 ETH" are two.
    if (atoms.some(atom => atom.metrics.some(([, metric]) => metric === 'AVAILABLE_BALANCE')) && scope.assets.length !== 1) missing.push(question('ONE_KIND', of(words, 'NUM'), { metric: 'AVAILABLE_BALANCE' }));
    const prepared = prepares ? preparedOf(next, type, scope) : null;
    if (prepared) { missing.push(...prepared.questions); assumed.push(...prepared.assumed); }
    return { ...base, expression: missing.some(item => !CHOICES.has(item.code)) ? null : expression, recipe: prepared?.recipe ?? null, missing, preset: assumed.includes('CONDITION') || assumed.includes('DIRECTION'), assumed };
  };
  return { types: kindsRead, said };
}
/** Questions about what to prepare: the condition beside them is already whole. */
const CHOICES: ReadonlySet<GuardianQuestionCode> = new Set(['RECIPE', 'AMOUNT', 'TARGET', 'CONVERT_TO', 'WIDTH', 'SLIPPAGE']);

// ── A change to a Guardian ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** The figures a word may mean in a Guardian that exists. A "liquidation alert" may be set on any figure of risk. */
const METRICS_OF: Readonly<Partial<Record<Figure, readonly GuardianMetric[]>>> = { HEALTH: ['HEALTH_FACTOR'], LTV: ['LTV'], LIQUIDATION: ['HEALTH_FACTOR', 'LIQUIDATION_DISTANCE', 'LTV'], COLLATERAL: ['COLLATERAL_USD'], DEBT: ['DEBT_USD'], BORROW_RATE: ['BORROW_APY'],
  SUPPLY_RATE: ['MARKET_APY', 'SUPPLY_APY'], RATE: ['BORROW_APY', 'MARKET_APY', 'SUPPLY_APY', 'BETTER_APY', 'BEST_APY'], APY: ['MARKET_APY', 'SUPPLY_APY', 'BETTER_APY', 'BEST_APY'],
  APY_BASE: ['MARKET_APY_BASE'], APY_REWARD: ['MARKET_APY_REWARD'], MARKET_LIQUIDITY: ['MARKET_LIQUIDITY_USD'], VALUE: ['POSITION_USD'],
  TVL: ['POOL_TVL_USD', 'MARKET_TVL_USD'], FEES: ['FEES_USD'], LOSS: ['IMPERMANENT_LOSS'], PEG: ['PEG_DEVIATION'], EXPOSURE: ['EXPOSURE_USD'], EDGE: ['RANGE_DISTANCE'] };
/** The figures the words of an edit may mean. A figure by its name says more than "liquidation", and "distance to liquidation" is one of its own. */
function metricsNamed(words: Words, textOf: (w: GuardianWord) => string): readonly GuardianMetric[] {
  const plain = figures(words, 'HEALTH', 'LTV'), named = words.flatMap((w): readonly GuardianMetric[] => w.k !== 'FIGURE' || w.figure === 'LIQUIDATION' && plain ? [] : w.figure === 'LIQUIDATION' && /dist[aâ]n/i.test(textOf(w)) ? ['LIQUIDATION_DISTANCE'] : METRICS_OF[w.figure] ?? []);
  return distinct([...named, ...kinds(words, 'IDLE') ? ['AVAILABLE_USD', 'AVAILABLE_BALANCE'] as const : [], ...kinds(words, 'REWARDS') ? ['FEES_USD'] as const : []]);
}
/** What a request to change a Guardian says, or null when it is no such request. Without an "if", its words are the change ("to 1.8", "for 3 hours") and the condition that exists keeps the rest. */
export function guardianEditRequest(read: GuardianText, types: readonly GuardianType[] = []): GuardianSaid | null {
  const { words } = read, regions = regionsOf(words), { lead, steps: next } = regions, all = of(lead, 'NUM'), from = all.length === 2 && lead.slice(lead.indexOf(all[0]!), lead.indexOf(all[1]!)).some(w => w.k === 'TO'), numbers = from ? all.slice(1) : all;
  const mode: GuardianMode | null = next.length ? 'PREPARE' : has(words, 'QUIET') || words.some((w, i) => w.k === 'ONLY' && (words[i + 1]?.k === 'WATCH' || words[i - 1]?.k === 'WATCH')) ? 'MONITOR' : has(words, 'TELL') ? 'NOTIFY' : null, type = types.length === 1 ? types[0]! : null;
  if (regions.conditions.length || numbers.length > 1 || has(lead, 'OUT', 'IN') && !has(lead, 'ALERTS')) {
    const request = guardianRequest(read, types), said = request?.said(request.types.length === 1 ? request.types[0]! : null);
    return said ? { ...said, mode, assumed: said.assumed.filter(item => item !== 'MODE') } : null;
  }
  if (has(words, 'NOT', 'OTHER', 'MORE', 'BETTER', 'PAYS', 'EVERYWHERE', 'SPAN')) return null;
  const missing: GuardianQuestion[] = [], [number] = numbers, [sign] = of(lead, 'CMP'), [time, late] = of(words, 'HOLD', 'TIME'), [every] = of(words, 'EVERY'), window = windowOf(words), scope = whereOf(words, type);
  if (late || of(lead, 'CMP').length > 1) return null;
  if (time && !lasts(time)) missing.push(question('TIME', [time]));
  // "Raise it by 0.2": FloFi sets a number, and that one is not in the words.
  if (number && (has(lead, 'BY') || !sign && !has(lead, 'TO') && of(lead, 'EDIT').some(w => w.up !== undefined))) missing.push(question('LEVEL', [...of(lead, 'BY'), number], { amount: number.n }));
  if (number && number.n.value === null) missing.push(question('READING', [number], { amount: number.n }));
  if (number?.n.unit === 'OTHER') missing.push(question('USD', [number], { amount: number.n }));
  const change: GuardianChange | null = number || time || every || window.nodes.length ? { amount: number?.n ?? null, from: from ? all[0]!.n : null, comparison: sign?.comparison ?? null, minutes: time?.minutes ?? null,
    checkEveryMinutes: every?.minutes ?? null, window: window.nodes[0] ?? null, metrics: metricsNamed(lead, w => read.text.slice(w.at, w.end)) } : null;
  const named = type ?? recipeType(next), prepared = mode === 'PREPARE' && named ? preparedOf(next, named, scope) : null;
  return { type, mode, scope, expression: null, recipe: prepared?.recipe ?? null, cooldownMinutes: of(words, 'COOL')[0]?.minutes ?? null, recovery: regions.recovery || has(words, 'RECOVER') ? true : null, change,
    missing: [...missing, ...window.questions, ...prepared?.questions ?? []], preset: false, assumed: prepared?.assumed ?? [] };
}
/** The one kind of Guardian that prepares a step, when only one does. */
function recipeType(next: Words): GuardianType | null {
  const [name, other] = distinct(of(next, 'RECIPE').map(w => w.recipe)), found = name && name !== 'FIX' && !other ? GUARDIAN_TYPES.filter(type => GUARDIAN_RECIPES[type].includes(name)) : [];
  return found.length === 1 ? found[0]! : null;
}
/** What a Guardian is made of besides where it looks, which needs the wallets of its owner. */
export type GuardianSettled = Pick<Guardian, 'type' | 'mode' | 'expression' | 'cooldownMinutes' | 'recovery' | 'recipe'>;
/** A whole request as those parts, or null while something is missing. What it did not say of how to tell comes from the kind's own starting point. */
export function guardianSettled({ type, mode, expression, recipe, cooldownMinutes, recovery, missing }: GuardianSaid): GuardianSettled | null {
  if (!type || !mode || !expression || missing.length) return null;
  const start = guardianPreset(type);
  return { type, mode, expression, cooldownMinutes: cooldownMinutes ?? start.cooldownMinutes, recovery: recovery ?? start.recovery, recipe };
}
/** Whether an edit only names the Guardian ("edit my Aave Guardian"): there is nothing to change yet, so its settings are what to open. */
export const saysNoChange = ({ mode, expression, recipe, cooldownMinutes, recovery, change, missing }: GuardianSaid): boolean => !mode && !expression && !recipe && cooldownMinutes === null && recovery === null && !change && !missing.length;
/** The side a figure of risk is watched on, when an edit names the figure and only its number ("change it to a health factor of 1.5"). */
const WATCHED_SIDE: Readonly<Partial<Record<GuardianMetric, Comparison>>> = { HEALTH_FACTOR: 'LT', LIQUIDATION_DISTANCE: 'LT', LTV: 'GT', PEG_DEVIATION: 'GT', FEES_USD: 'GT', RANGE_DISTANCE: 'LT' };
const mapped = (node: Node, change: (node: Node) => Node): Node => change(node.op === 'AND' || node.op === 'OR' ? { ...node, nodes: node.nodes.map(child => mapped(child, change)) } : node.op === 'NOT' || node.op === 'SUSTAINED' ? { ...node, node: mapped(node.node, change) } : node);
/** The condition without its days and hours, and those apart: only the ones that hold for all of it. */
const unwindowed = (root: Node): { readonly core: Node; readonly windows: readonly Node[] } => {
  const timed = (node: Node) => node.op === 'DURING' || node.op === 'NOT' && node.node.op === 'DURING', windows = root.op === 'AND' ? root.nodes.filter(timed) : [], rest = root.op === 'AND' && windows.length ? group('AND', root.nodes.filter(node => !timed(node))) : root;
  return { core: rest ?? root, windows: rest ? windows : [] };
};
/** What a comparison is counted in: a change of a rate moves in points, and of an amount in percent. */
const unitOf = (leaf: GuardianPredicate) => leaf.change ? guardianChange(leaf.metric)! : guardianMetricUnit(leaf.metric);
/**
 * A Guardian as it is after an edit, or what the edit leaves open. A number replaces the one of the comparison it fits, and nothing else moves: "change it to 1.8" keeps the side, the time and the days.
 * A bare number takes the unit of the only comparison there is, except where it may be a health factor beside a distance to liquidation: 1.8% would be an alert that comes too late.
 *
 * `typed`: of a request in closed fields (`guardian-spec.ts`) and not of words, which leave things out. A figure it names is that one and never another that takes the same unit, a condition is the whole
 * new one, a side says whether a move is a rise or a fall, and a time of 0 is none.
 */
export function guardianEdited(current: GuardianSettled, said: GuardianSaid, typed = false): { readonly ok: true; readonly value: GuardianSettled } | { readonly ok: false; readonly missing: readonly GuardianQuestion[] } {
  const refuse = (code: GuardianQuestionCode, more: Omit<GuardianQuestion, 'code' | 'at' | 'end'> = {}) => ({ ok: false as const, missing: [{ code, ...more, at: 0, end: 0 }] });
  if (said.missing.length) return { ok: false, missing: said.missing };
  if (said.type && said.type !== current.type) return refuse('ONE_KIND');
  const mode = said.mode ?? current.mode, recipes = GUARDIAN_RECIPES[current.type], recipe = mode === 'PREPARE' ? said.recipe ?? current.recipe : null, { change } = said, leaves = leavesOf(current.expression.root).filter(leaf => guardianMetricUnit(leaf.metric) !== 'STATE');
  if (mode === 'PREPARE' && !recipe || recipe && !recipes.includes(recipe.kind)) return refuse('RECIPE', { recipes });
  let { core, windows } = unwindowed(current.expression.root), every = current.expression.checkEveryMinutes;
  if (said.expression) {
    const next = unwindowed(said.expression.root), told = leavesOf(next.core), own = leavesOf(core), sustained = nodesOf(next.core).flatMap(node => node.op === 'SUSTAINED' ? [node.minutes] : []);
    // The same figures with other numbers change in place. Anything else is a new condition, whole.
    const inPlace = !typed && told.length < own.length && !sustained.length && told.every(leaf => own.filter(item => item.metric === leaf.metric).length === 1);
    core = inPlace ? mapped(core, node => { const leaf = node.op === 'IS' ? told.find(item => item.metric === node.metric) : undefined; return leaf ? { ...leaf, id: node.id } : node; }) : typed && !sustained.length ? lasting(next.core, core.op === 'SUSTAINED' ? core.minutes : null) : next.core;
    if (next.windows.length) windows = next.windows;
  }
  if (change?.amount) {
    const { amount, comparison, metrics } = change, [other] = metrics, side = other && (comparison ?? WATCHED_SIDE[other]), ratio = other && guardianMetricUnit(other) === 'RATIO', only = leaves.length === 1 ? leaves[0]! : null;
    // "Change it to a health factor of 1.5", of a Guardian on the distance to liquidation: another figure in the place of the only one it had.
    if (metrics.length === 1 && only && only.metric !== other && side && guardianMetrics(current.type).includes(other!) && (ratio ? amount.unit === null : amount.unit === guardianMetricUnit(other!))) {
      const root = mapped(current.expression.root, node => node.op === 'IS' && node.id === only.id ? { op: 'IS', id: node.id, metric: other!, comparison: side, value: amount.value!, ...typed && comparesMarkets(other!) ? { market: { networks: [], minTvlUsd: null } } : {} } : node);
      return guardianEdited({ ...current, expression: { ...current.expression, root } }, { ...said, change: { ...change, amount: null } }, typed);
    }
    const meant = metrics.length ? leaves.filter(leaf => metrics.includes(leaf.metric)) : leaves;
    // Without a side to compare the other figure on, that is asked. `metrics` empty: no number of this Guardian is of it.
    if (typed && other && !meant.length) return only && !side && (ratio ? amount.unit === null : amount.unit === guardianMetricUnit(other)) ? refuse('DIRECTION', { metric: other, amount }) : refuse('VALUE', { metric: other, metrics: [] });
    const named = meant.length ? meant : leaves, was = change.from ? named.filter(leaf => leaf.value.replace('-', '') === change.from!.value) : [];
    // "From 1.5 to 1.8" says which of several numbers it is. Of a single one, the owner sees the number it has on the card.
    const list = was.length ? was : named, exact = list.filter(leaf => amount.unit === null ? unitOf(leaf) === 'RATIO' : unitOf(leaf) === amount.unit), leaf = exact.length === 1 ? exact[0]! : amount.unit === null && list.length === 1 ? list[0]! : null;
    if (!leaf) {
      const points = amount.unit === 'PERCENT' && !exact.length ? list.filter(item => unitOf(item) === 'POINTS') : [];
      return points.length === 1 ? refuse('POINTS', { metric: points[0]!.metric, amount }) : list.length > 1 ? refuse('WHICH', { amount, metrics: list.map(item => item.metric) }) : refuse('VALUE', list[0] ? { metric: list[0].metric } : {});
    }
    if (amount.unit === null && (leaf.metric === 'LIQUIDATION_DISTANCE' || leaf.metric === 'LTV') && compareDecimals(amount.value, '10') === -1) return refuse('PERCENT', { metric: leaf.metric, amount });
    const value = leaf.change && (typed && comparison ? isBelow(comparison) : leaf.value.startsWith('-')) ? `-${amount.value}` : amount.value!;
    core = mapped(core, node => node.op === 'IS' && node.id === leaf.id ? { ...node, value, comparison: comparison ?? node.comparison } : node);
  }
  if (change?.minutes) {
    const { minutes } = change, held = nodesOf(core).filter(node => node.op === 'SUSTAINED').length;
    if (held > 1) return refuse('HOLD');
    core = held ? mapped(core, node => node.op === 'SUSTAINED' ? { ...node, minutes } : node) : lasting(core, minutes);
  } else if (typed && change?.minutes === 0) core = mapped(core, node => node.op === 'SUSTAINED' ? node.node : node);
  // Hours alone keep the days of the one window there is, and days alone its hours. Both are the whole of it, and days that are left out stay out beside a part alone.
  const { during } = change ?? {}, part = during && !(during.weekdays && during.from !== undefined && during.to !== undefined) ? during : null, timed = windows.filter(node => node.op === 'DURING');
  if (change?.window && part && timed.length > 1) return refuse('TIMES');
  if (change?.window) windows = !part ? [change.window] : timed.length ? windows.map(node => node === timed[0] ? { ...node, ...part } as Node : node) : [...windows, change.window];
  const root = numbered(group('AND', [core, ...windows])!), shortest = shortestHold(root);
  // Only another time asks for another interval: a new number leaves how often it is checked as it was.
  // One that watches an allocation looks on its own days: an interval would change nothing.
  if (current.type === 'ALLOCATION' && change?.checkEveryMinutes) return refuse('TIME', { metric: 'ALLOCATION_DRIFT' });
  every = change?.checkEveryMinutes ?? said.expression?.checkEveryMinutes ?? (change?.minutes && every > shortest / 2 ? Math.min(every, intervalOf(current.type, root)) : every);
  const read = readGuardianExpression({ version: 1, root, checkEveryMinutes: every }, current.type);
  if (!read.ok) return read.code === 'CONDITION_THRESHOLD_INVALID' ? refuse('VALUE', leaves.length === 1 ? { metric: leaves[0]!.metric } : {}) : refuse(read.code === 'CONDITION_TOO_COMPLEX' ? 'TOO_MANY' : 'TIME');
  return { ok: true, value: { type: current.type, mode, expression: read.expression, cooldownMinutes: said.cooldownMinutes ?? current.cooldownMinutes, recovery: said.recovery ?? current.recovery, recipe } };
}

// ── The two readings other modules ask for ───────────────────────────────────────────────────────────────────────────────────────────────
/** What a CREATE, EDIT or PREPARE message says, of the kind the intent names. Null: these words are no such request. With several kinds, `type` is null and `guardianDrafts` has each. */
export function guardianDraft(message: string, intent: Pick<GuardianIntent, 'op' | 'types'>, language: Language = 'EN'): GuardianSaid | null {
  const read = guardianWords(message, language), types = intent.types ?? [];
  if (read.odd) return null;
  if (intent.op === 'EDIT') return guardianEditRequest(read, types);
  const request = guardianRequest(read, types, intent.op === 'PREPARE');
  return request && request.said(types.length === 1 ? types[0]! : request.types.length === 1 ? request.types[0]! : null);
}
/** One draft for each kind a message names: "monitor all my DeFi positions" is one Guardian of loans and one of pools. */
export const guardianDrafts = (message: string, intent: Pick<GuardianIntent, 'op' | 'types'>, language: Language = 'EN'): readonly GuardianSaid[] => {
  const types = intent.types ?? [], drafts = types.length > 1 ? types.map(type => guardianDraft(message, { op: intent.op, types: [type] }, language)) : [guardianDraft(message, intent, language)];
  return drafts.filter((draft): draft is GuardianSaid => draft !== null);
};
