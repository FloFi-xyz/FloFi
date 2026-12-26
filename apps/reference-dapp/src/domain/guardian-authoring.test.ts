// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-POSITION-GUARDIAN-001 (P08, P09): what a request says, as the exact condition and recipe the server takes. Nothing a person did not say may look like their choice: a number, a unit, a side or a time
// that is not in the words is FloFi's starting point and marked, or it is asked.
import { describe, expect, it } from 'vitest';
import { leavesOf, nodesOf } from '../automations/expression';
import { GUARDIAN_LIMITS, GUARDIAN_RECIPES, GUARDIAN_TYPES, guardianPreset, readGuardianExpression, readGuardianRecipe, type GuardianExpression, type GuardianRecipe, type GuardianType } from '../automations/guardian';
import type { Language } from '../i18n/language';
import { guardianDraft, guardianDrafts, guardianEdited, guardianSettled, saysNoChange, type GuardianAssumed, type GuardianQuestionCode, type GuardianSaid, type GuardianSettled } from './guardian-authoring';
import { guardianIntent } from './guardian-intent';
import { ASSETS, CHANGED, LENDING, LIQUIDITY, OPEN, OWNER, SPOKEN } from './guardian-intent.corpus';
import { guardianWords, wordsOfKind } from './guardian-words';

type Node = GuardianExpression['root'];
type Bare = Record<string, unknown>;
/** An expression without the ids, which only say the order of its parts. */
const bare = (node: Node): Bare => { const { id: _id, ...rest } = node as unknown as Bare & { id: string }; void _id; return { ...rest, ...rest.node ? { node: bare(rest.node as Node) } : {}, ...rest.nodes ? { nodes: (rest.nodes as Node[]).map(bare) } : {} }; };
const is = (metric: string, comparison: 'LT' | 'LTE' | 'GT' | 'GTE', value: string, more: Bare = {}): Bare => ({ op: 'IS', metric, comparison, value, ...more });
const held = (minutes: number, node: Bare): Bare => ({ op: 'SUSTAINED', minutes, node }), and = (...nodes: Bare[]): Bare => ({ op: 'AND', nodes }), or = (...nodes: Bare[]): Bare => ({ op: 'OR', nodes }), changed = { change: true };
const HERE = { market: { networks: [], minTvlUsd: null } }, WEEKDAYS: Bare = { op: 'DURING', weekdays: [1, 2, 3, 4, 5], from: '00:00', to: '24:00' };
const drafts = (text: string, language: Language = 'EN'): readonly GuardianSaid[] => { const intent = guardianIntent(text, { language }); return intent ? guardianDrafts(text, intent, language) : []; };
const only = (text: string, language: Language = 'EN'): GuardianSaid => { const found = drafts(text, language); expect(found, text).toHaveLength(1); return found[0]!; };
const codes = (said: GuardianSaid) => said.missing.map(item => item.code);

describe('the examples that must be exact', () => {
  type Row = readonly [en: string, pt: string, type: GuardianType, root: Bare, every: number, more?: { readonly mode?: string; readonly recipe?: GuardianRecipe; readonly assumed?: readonly GuardianAssumed[]; readonly preset?: true }];
  const rows: readonly Row[] = [
    ['Monitor my Aave position and tell me if my health factor drops below 1.5', 'Monitore minha posição na Aave e me avise se meu fator de saúde cair abaixo de 1,5', 'LENDING', is('HEALTH_FACTOR', 'LT', '1.5'), 15],
    ['Notify me if the interest rate on my loan increases by more than two percentage points', 'Me avise se a taxa de juros do meu empréstimo aumentar mais de dois pontos percentuais', 'LENDING', is('BORROW_APY', 'GT', '2', changed), 15],
    ['Notify me if my loan position is close to liquidation', 'Avise-me se minha posição de empréstimo estiver próxima da liquidação', 'LENDING', is('LIQUIDATION_DISTANCE', 'LT', '20'), 15, { preset: true, assumed: ['CONDITION'] }],
    ['Notify me when my pool goes out of range', 'Me avise quando minha pool sair do intervalo', 'LIQUIDITY', is('IN_RANGE', 'LT', '1'), 15],
    ['Prepare a rebalance when my position is outside its range for more than two hours', 'Prepare um rebalanceamento quando minha posição ficar fora do intervalo por mais de duas horas', 'LIQUIDITY', held(120, is('IN_RANGE', 'LT', '1')), 15,
      { mode: 'PREPARE', recipe: { kind: 'REBALANCE', range: { kind: 'KEEP_WIDTH' }, slippageBps: 100 }, assumed: ['RANGE', 'SLIPPAGE'] }],
    ['Notify me when my SOL/USDC pool goes out of range and prepare a new position', 'Avise-me quando minha pool SOL/USDC sair do intervalo e prepare uma nova posição', 'LIQUIDITY', is('IN_RANGE', 'LT', '1'), 15,
      { mode: 'PREPARE', recipe: { kind: 'REBALANCE', range: { kind: 'KEEP_WIDTH' }, slippageBps: 100 }, assumed: ['RANGE', 'SLIPPAGE'] }],
    ['Notify me if any stablecoin I own deviates more than 0.5% from its peg for ten minutes', 'Me avise se qualquer stablecoin que eu tenho desviar mais de 0,5% da paridade por dez minutos', 'STABLECOIN', held(10, is('PEG_DEVIATION', 'GT', '0.5')), 5],
    ['Notify me if another supported USDC lending market offers at least two percentage points more yield for 24 hours', 'Me avise se outro mercado de empréstimo suportado de USDC oferecer pelo menos dois pontos percentuais a mais por 24 horas', 'YIELD', held(1_440, is('BETTER_APY', 'GTE', '2', HERE)), 60, { assumed: ['MARKETS'] }],
    ['Tell me when I have more than 500 USDC available and there is a supported lending opportunity above 5% APY', 'Me avise quando eu tiver mais de 500 USDC disponíveis e houver uma oportunidade de empréstimo suportada acima de 5% de APY', 'IDLE', and(is('AVAILABLE_BALANCE', 'GT', '500'), is('BEST_APY', 'GT', '5', HERE)), 60, { assumed: ['MARKETS'] }],
    ['Notify me if the TVL of my pool falls 20%', 'Me avise se o TVL da minha pool cair 20%', 'LIQUIDITY', is('POOL_TVL_USD', 'LTE', '-20', changed), 15],
    ['Notify me if the liquidity of my SOL/USDC pool drops by more than 30%', 'Me avise se a liquidez da minha pool SOL/USDC cair mais de 30%', 'LIQUIDITY', is('POOL_TVL_USD', 'LT', '-30', changed), 15],
    ['Notify me when my pool has more than $50 in fees to collect', 'Me avise quando minha pool tiver mais de $50 em taxas a coletar', 'REWARDS', is('FEES_USD', 'GT', '50'), 60],
    ['Notify me when my pool goes out of range, only on weekdays', 'Me avise quando minha pool sair do intervalo, só em dias úteis', 'LIQUIDITY', and(is('IN_RANGE', 'LT', '1'), WEEKDAYS), 15],
    ['When my health factor falls below 1.3, prepare a repayment until it is 2', 'Quando meu fator de saúde cair abaixo de 1,3, prepare um pagamento até ele chegar a 2', 'LENDING', is('HEALTH_FACTOR', 'LT', '1.3'), 15, { mode: 'PREPARE', recipe: { kind: 'REPAY', target: { metric: 'HEALTH_FACTOR', value: '2' } } }],
    ['Prepare a rebalance with 7.5% on each side and 0.5% slippage when my pool goes out of range', 'Prepare um rebalanceamento com 7,5% de cada lado e 0,5% de slippage quando minha pool sair da faixa', 'LIQUIDITY', is('IN_RANGE', 'LT', '1'), 15, { mode: 'PREPARE', recipe: { kind: 'REBALANCE', range: { kind: 'PERCENT', percent: '7.5' }, slippageBps: 50 } }],
    ['Notify me when another market on Base or Arbitrum with at least $10 million of TVL pays 1.5 points more than my deposit', 'Me avise quando outro mercado na Base ou na Arbitrum com pelo menos $10 milhões de TVL pagar 1,5 ponto a mais que meu depósito', 'YIELD', is('BETTER_APY', 'GTE', '1.5', { market: { networks: ['arbitrum-one', 'base'], minTvlUsd: '10000000' } }), 60],
    ['Notify me if my health factor is below 1.5 or my LTV is above 70%', 'Me avise se meu fator de saúde estiver abaixo de 1,5 ou meu LTV estiver acima de 70%', 'LENDING', or(is('HEALTH_FACTOR', 'LT', '1.5'), is('LTV', 'GT', '70')), 15],
    ['Notify me when my health factor is below 1.5 and my LTV is above 70% for 2 hours', 'Me avise quando meu fator de saúde estiver abaixo de 1,5 e meu LTV estiver acima de 70% por 2 horas', 'LENDING', held(120, and(is('HEALTH_FACTOR', 'LT', '1.5'), is('LTV', 'GT', '70'))), 15, { assumed: ['HOLD'] }],
    ['Notify me if my borrow rate moves 2 points', 'Me avise se a taxa do meu empréstimo variar 2 pontos', 'LENDING', or(is('BORROW_APY', 'GTE', '2', changed), is('BORROW_APY', 'LTE', '-2', changed)), 15],
    ['Notify me when my collateral falls below $5,000', 'Me avise quando minha garantia cair abaixo de $5.000', 'LENDING', is('COLLATERAL_USD', 'LT', '5000'), 15],
  ];
  it.each(rows.map(row => [row[0], row] as const))('%s', (_, [en, pt, type, root, every, more = {}]) => {
    for (const [text, language] of [[en, 'EN'], [pt, 'PT']] as const) {
      const said = only(text, language);
      expect(said, text).toMatchObject({ type, mode: more.mode ?? 'NOTIFY', missing: [], preset: more.preset ?? false, assumed: more.assumed ?? [], recipe: more.recipe ?? null, change: null });
      expect(bare(said.expression!.root), text).toEqual(root); expect(said.expression!.checkEveryMinutes, text).toBe(every);
      expect(guardianSettled(said), text).toMatchObject({ type, mode: more.mode ?? 'NOTIFY', expression: said.expression, recipe: more.recipe ?? null });
    }
  });
});

describe('every reading is one the server takes', () => {
  const ALL = [...OWNER, ...LENDING, ...LIQUIDITY, ...ASSETS, ...OPEN, ...CHANGED, ...SPOKEN].flatMap(([en, pt]) => [...en ? [[en, 'EN'] as const] : [], ...pt ? [[pt, 'PT'] as const] : []]);
  it('a condition and a recipe are already in the form the closed readers keep, and one that is missing something is never whole', () => {
    for (const [text, language] of ALL) for (const said of drafts(text, language)) {
      if (said.expression) { expect(readGuardianExpression(said.expression, said.type!), text).toEqual({ ok: true, expression: said.expression }); expect(leavesOf(said.expression.root).length, text).toBeLessThanOrEqual(GUARDIAN_LIMITS.predicates); }
      if (said.recipe) { expect(readGuardianRecipe(said.recipe), text).toEqual(said.recipe); expect(GUARDIAN_RECIPES[said.type!] as readonly string[], text).toContain(said.recipe.kind); }
      expect(said.recipe === null || said.mode === 'PREPARE', text).toBe(true); if (said.missing.length) expect(guardianSettled(said), text).toBeNull();
      for (const { at, end } of said.missing) expect(end > at && end <= text.length, text).toBe(true);
    }
  });
  it('a whole reading drops no number, time or limit that was said: each is in the condition, in the recipe or in the change', () => {
    let whole = 0;
    for (const [text, language] of ALL) {
      const { words } = guardianWords(text, language), found = drafts(text, language); if (!found.length || found.some(said => said.missing.length)) continue;
      const told = JSON.stringify(found.map(({ expression, recipe, change, cooldownMinutes }) => ({ expression, recipe, change, cooldownMinutes }))); whole++;
      for (const { n } of wordsOfKind(words, 'NUM')) expect(told, `${text}: ${n.value}`).toMatch(new RegExp(`"-?${n.value!.replace('.', '\\.')}"`));
      const times = found.flatMap(said => [...said.expression ? nodesOf(said.expression.root).flatMap(node => node.op === 'SUSTAINED' ? [node.minutes] : []) : [], said.expression?.checkEveryMinutes, said.change?.minutes, said.change?.checkEveryMinutes, said.cooldownMinutes]);
      for (const time of wordsOfKind(words, 'HOLD', 'TIME', 'EVERY', 'COOL')) expect(times, text).toContain(time.minutes);
      if (wordsOfKind(words, 'WHEN').length) expect(told, text).toContain('"DURING"');
      for (const { bps } of wordsOfKind(words, 'SLIPPAGE')) expect(told, text).toContain(`"slippageBps":${bps}`);
    }
    expect(whole).toBeGreaterThan(200);
  });
  it('a condition without the person\'s own number is FloFi\'s starting point, unchanged, and marked', () => {
    const WORDS: Readonly<Record<(typeof GUARDIAN_TYPES)[number], string>> = { LENDING: 'loan', LIQUIDITY: 'pool', STABLECOIN: 'stablecoin', YIELD: 'yield', IDLE: 'idle balance', REWARDS: 'rewards' };
    for (const type of GUARDIAN_TYPES) { const said = only(`Create a ${WORDS[type]} Guardian`), start = guardianPreset(type); expect(said, type).toMatchObject({ type, preset: true, mode: 'NOTIFY', missing: [] }); expect(said.assumed, type).toEqual(expect.arrayContaining(['CONDITION', 'MODE'])); expect(said.expression, type).toEqual(start.expression);
      expect(guardianSettled(said), type).toEqual({ type, mode: 'NOTIFY', expression: start.expression, cooldownMinutes: start.cooldownMinutes, recovery: start.recovery, recipe: null }); }
    expect(only('Monitor my Aave position').expression).toEqual(guardianPreset('LENDING', { aave: true }).expression); expect(only('Monitor my Kamino position').expression).toEqual(guardianPreset('LENDING').expression); expect(only('Tell me when I have idle USDC').expression).toEqual(guardianPreset('IDLE').expression);
  });
});

describe('points are not percent', () => {
  type Case = readonly [words: string, asked: GuardianQuestionCode | null, leaf?: Bare];
  const rates: readonly Case[] = [
    ['rises by 2%', 'POINTS'], ['rises 2%', 'POINTS'], ['rises by more than 2 percent', 'POINTS'], ['falls by 2%', 'POINTS'], ['rises by 2', 'POINTS'], ['changes by 2%', 'POINTS'],
    ['rises by 2 percentage points', null, is('BORROW_APY', 'GTE', '2', changed)], ['rises by more than 2 pp', null, is('BORROW_APY', 'GT', '2', changed)], ['falls by 2 points', null, is('BORROW_APY', 'LTE', '-2', changed)], ['rises by 150 bps', null, is('BORROW_APY', 'GTE', '1.5', changed)], ['falls more than 50 basis points', null, is('BORROW_APY', 'LT', '-0.5', changed)],
    ['rises above 8%', null, is('BORROW_APY', 'GT', '8')], ['rises to 8%', null, is('BORROW_APY', 'GTE', '8')], ['is at most 3%', null, is('BORROW_APY', 'LTE', '3')], ['goes above 8', 'PERCENT'], ['goes above $8', 'LEVEL'], ['rises to 8 points', 'LEVEL'], ['is 8%', 'DIRECTION'],
  ];
  it.each(rates.map(row => [row[0], row] as const))('my borrow rate %s', (_, [how, asked, leaf]) => {
    const said = only(`Notify me if my borrow rate ${how}`);
    if (asked) { expect(codes(said)).toEqual([asked]); expect(said.expression).toBeNull(); } else { expect(codes(said)).toEqual([]); expect(bare(said.expression!.root)).toEqual(leaf); expect(said.preset).toBe(false); }
  });
  const others: readonly Case[] = [
    ['Notify me if another market pays 2% more than my deposit', 'POINTS'], ['Notify me if another market pays at least 2 points more', null, is('BETTER_APY', 'GTE', '2', HERE)], ['Me avise se outro mercado pagar 2% a mais que meu depósito', 'POINTS'], ['Me avise se outro mercado pagar mais de 2 p.p. a mais', null, is('BETTER_APY', 'GT', '2', HERE)],
    ['Notify me if my pool TVL falls by 2 points', 'LEVEL'], ['Notify me if my pool TVL falls below 20%', 'LEVEL'], ['Notify me if my pool TVL falls below 20', 'USD'], ['Notify me if my health factor falls below 1.5%', 'LEVEL'], ['Notify me if my health factor falls 0.2', 'LEVEL'],
    ['Notify me if my LTV rises 5%', 'LEVEL'], ['Notify me if my stablecoins deviate 1', 'PERCENT'], ['Notify me if my collateral falls below €5000', 'USD'], ['Notify me if my collateral falls below 2 ETH', 'USD'], ['Notify me if my health factor falls above 1.5', 'DIRECTION'],
  ];
  it.each(others.map(row => [row[0], row] as const))('%s', (_, [text, asked, leaf]) => { const said = only(text, /[ãçõé]| se /.test(text) ? 'PT' : 'EN'); if (asked) { expect(codes(said)).toEqual([asked]); expect(said.expression).toBeNull(); } else expect(bare(said.expression!.root)).toEqual(leaf); });
});

describe('a number is read as it was written', () => {
  it.each<readonly [text: string, language: Language, value: string]>([
    ['Notify me if my collateral falls below $5,000', 'EN', '5000'], ['Me avise se minha garantia cair abaixo de $5.000', 'PT', '5000'], ['Me avise se minha garantia cair abaixo de $5.000,50', 'PT', '5000.5'], ['Notify me if my collateral falls below $1.5 million', 'EN', '1500000'], ['Notify me if my collateral falls below five thousand dollars', 'EN', '5000'],
    ['Me avise se minha garantia cair abaixo de cinco mil dólares', 'PT', '5000'], ['Notify me if my collateral falls below $5k', 'EN', '5000'], ['Notify me if my LTV goes above seventy-five percent', 'EN', '75'], ['Me avise se meu LTV passar de setenta e cinco por cento', 'PT', '75'], ['Notify me if my health factor falls below one and a half', 'EN', '1.5'],
    ['Me avise se meu fator de saúde cair abaixo de um e meio', 'PT', '1.5'], ['Notify me if my health factor falls below 1,5', 'EN', '1.5'], ['Me avise se meu fator de saúde cair abaixo de 1.5', 'PT', '1.5'], ['Notify me if my health factor falls below one point two five', 'EN', '1.25'],
  ])('%s', (text, language, value) => { const said = only(text, language); expect(codes(said)).toEqual([]); expect(leavesOf(said.expression!.root).map(leaf => leaf.value)).toEqual([value]); });
  it('one that has two readings is asked, with both', () => {
    for (const [text, language] of [['Notify me if my collateral falls below $5.000', 'EN'], ['Me avise se minha garantia cair abaixo de $5,000', 'PT']] as const) { const said = only(text, language); expect(codes(said), text).toEqual(['READING']); expect([...said.missing[0]!.amount!.readings].sort(), text).toEqual(['5', '5000']); expect(said.expression, text).toBeNull(); }
  });
  it.each([['10 minutes', 10], ['ten minutes', 10], ['half an hour', 30], ['an hour and a half', 90], ['2h30', 150], ['a day', 1_440], ['3 days straight', 4_320], ['at least two hours', 120]])('for %s', (time, minutes) => {
    const said = only(`Notify me if my pool is out of range for ${time}`); expect(bare(said.expression!.root)).toEqual(held(minutes, is('IN_RANGE', 'LT', '1'))); expect(said.expression!.checkEveryMinutes * 2).toBeLessThanOrEqual(Math.max(minutes, 10));
  });
  it('a time that no check can see is asked', () => { for (const time of ['2 minutes', '30 days', '1 minute']) expect(codes(only(`Notify me if my pool is out of range for ${time}`)), time).toEqual(['TIME']); });
});

describe('what cannot be one Guardian', () => {
  it('two kinds joined by "or" are two, each with its own half; joined by "and" they are asked about', () => {
    const two = drafts('Notify me if my pool goes out of range or my health factor falls below 1.5'); expect(two.map(said => [said.type, bare(said.expression!.root)])).toEqual([['LIQUIDITY', is('IN_RANGE', 'LT', '1')], ['LENDING', is('HEALTH_FACTOR', 'LT', '1.5')]]);
    expect(codes(only('Notify me if my pool is out of range and my health factor is below 1.5'))).toContain('ONE_KIND');
  });
  it('more comparisons than one Guardian takes, "and" beside "or", and a comma alone are asked', () => {
    expect(codes(only('Notify me if my health factor is below 1.5 or my LTV is above 70% or my collateral is below $5,000 or my borrow rate is above 8% or my available liquidity is below $1 million'))).toContain('TOO_MANY');
    expect(codes(only('Notify me if my health factor is below 1.5 and my LTV is above 70% or my collateral is below $5,000'))).toEqual(['GROUPING']); expect(codes(only('Notify me if my health factor is below 1.5, my LTV is above 70%'))).toEqual(['GROUPING']);
  });
  it('what a pool pays, what it lost and a coin of another currency are figures of their own, never another one in their place', () => {
    for (const [text, type, metric] of [['Notify me if the APY of my pool falls below 10%', 'LIQUIDITY', 'POOL_APY'], ['Notify me if my impermanent loss goes above 5%', 'LIQUIDITY', 'IMPERMANENT_LOSS'], ['Notify me if my EURC loses its peg', 'STABLECOIN', 'PEG_DEVIATION']] as const) {
      const said = only(text); expect(said.missing, text).toEqual([]); expect(said.type, text).toBe(type); expect(JSON.stringify(said.expression), text).toContain(`"metric":"${metric}"`); }
    // A euro coin is not compared with a dollar: its price in dollars is another alert.
    expect(JSON.stringify(drafts('Notify me if my EURC falls below $0.99').map(said => said.expression))).not.toContain('PEG_DEVIATION');
  });
  it('an amount in a step is asked about, as no recipe holds one', () => {
    for (const text of ['Prepare a repayment of 500 USDC when my health factor falls below 1.5', 'Prepare a withdrawal of 50% when my health factor falls below 1.2', 'Prepare a deposit of 500 USDC when I have more than 500 USDC available']) expect(codes(only(text)), text).toContain('AMOUNT');
    expect(JSON.stringify([...OWNER, ...LENDING, ...LIQUIDITY, ...ASSETS].flatMap(([en]) => en ? drafts(en).map(said => said.recipe) : []))).not.toMatch(/amount|units|"value":"500"/);
  });
  it('a target a loan cannot be brought to is asked: a health factor of 1 is the liquidation itself', () => {
    for (const target of ['1', '0.9', '500']) expect(codes(only(`Prepare a repayment until my health factor is ${target} when it falls below 1.3`)), target).toEqual(['TARGET']);
    expect(only('Prepare a repayment until my LTV is 50% when it goes above 70%').recipe).toEqual({ kind: 'REPAY', target: { metric: 'LTV', value: '50' } });
  });
  it('a health factor is Aave\'s alone: of another lender it is asked for another figure, in the condition and in the target', () => {
    for (const protocol of ['Kamino', 'Jupiter Lend']) { expect(only(`Notify me if the health factor of my ${protocol} loan falls below 1.5`), protocol).toMatchObject({ expression: null, missing: [{ code: 'NOT_STATED', metric: 'HEALTH_FACTOR' }] }); expect(codes(only(`Monitor my ${protocol} loan and warn me at a health factor of 1.5`)), protocol).toContain('NOT_STATED');
      expect(only(`Prepare a repayment until my health factor is 2 when the LTV of my ${protocol} loan goes above 70%`), protocol).toMatchObject({ recipe: null, missing: [{ code: 'TARGET', metric: 'LTV' }] }); }
    expect(codes(only('Notify me if the health factor of my Aave loan falls below 1.5'))).toEqual([]); expect(codes(only('Notify me if my health factor falls below 1.5'))).toEqual([]);
  });
  it('a coin to convert into is one of the issuers\' own, by its address on each network', () => {
    expect(only('Prepare a conversion of my USDC to USDT on Ethereum when it loses its peg').recipe).toEqual({ kind: 'CONVERT', to: { ethereum: 'ethereum:0xdac17f958d2ee523a2206206994597c13d831ec7' }, slippageBps: 100 });
    for (const text of ['Prepare a conversion of my USDC when it loses its peg', 'Prepare a conversion of my USDC to DAI when it loses its peg', 'Prepare a conversion of my USDC to USDC when it loses its peg']) expect(codes(only(text)), text).toEqual(['CONVERT_TO']);
  });
});

describe('where to look', () => {
  it.each<readonly [text: string, scope: Bare]>([
    ['Monitor all my wallets for depeg events', { all: true, wallets: 'ALL', protocols: [], networks: [], assets: [] }], ['Notify me when my SOL/USDC pool on Orca goes out of range', { all: false, wallets: null, protocols: ['Orca Whirlpools'], networks: [], assets: ['SOL', 'USDC'] }],
    ['Monitor my Aave positions on Base and Arbitrum', { all: true, wallets: null, protocols: ['Aave V3'], networks: ['arbitrum-one', 'base'], assets: [] }], ['Notify me if my USDC on Aave loses its peg', { all: false, wallets: null, protocols: [], networks: [], assets: ['USDC'] }],
    ['Notify me when another market on Base pays 2 points more than my USDC deposit', { all: false, wallets: null, protocols: [], networks: [], assets: ['USDC'] }],
  ])('%s', (text, scope) => expect(only(text).scope).toEqual(scope));
  it('two subjects in one sentence keep their own places', () => {
    const [loan, pool] = drafts('Monitor my Aave position and my SOL/USDC pool'); expect(loan).toMatchObject({ type: 'LENDING', scope: { protocols: ['Aave V3'], assets: [] } }); expect(pool).toMatchObject({ type: 'LIQUIDITY', scope: { protocols: [], assets: ['SOL', 'USDC'] } });
  });
});

describe('a change to a Guardian that exists', () => {
  const at = (type: GuardianType, over: Partial<GuardianSettled> = {}, aave = false): GuardianSettled => { const { expression, cooldownMinutes, recovery } = guardianPreset(type, { aave }); return { type, mode: 'NOTIFY', expression, cooldownMinutes, recovery, recipe: null, ...over }; };
  const settled = (text: string): GuardianSettled => guardianSettled(only(text))!;
  const edit = (text: string, current: GuardianSettled, language: Language = 'EN') => { const intent = guardianIntent(text, { language, last: { ids: ['a'], types: [current.type] } })!; expect(intent?.op, text).toBe('EDIT'); return guardianEdited(current, guardianDraft(text, { ...intent, types: [current.type] }, language)!); };
  const HEALTH = at('LENDING', {}, true), DISTANCE = at('LENDING'), RANGE = at('LIQUIDITY'), PEG = at('STABLECOIN'), BETTER = at('YIELD'), IDLE = at('IDLE');
  it.each<readonly [en: string, pt: string, current: GuardianSettled, root: Bare, every: number]>([
    ['change it to 1.8', 'muda para 1,8', HEALTH, is('HEALTH_FACTOR', 'LT', '1.8'), 15], ['make it above 2', 'muda para acima de 2', HEALTH, is('HEALTH_FACTOR', 'GT', '2'), 15], ['change it to 25%', 'muda para 25%', DISTANCE, is('LIQUIDATION_DISTANCE', 'LT', '25'), 15],
    ['change my liquidation alert to a health factor of 1.6', 'muda meu alerta de liquidação para fator de saúde 1,6', DISTANCE, is('HEALTH_FACTOR', 'LT', '1.6'), 15], ['make it 1% for 30 minutes', 'muda para 1% por 30 minutos', PEG, held(30, is('PEG_DEVIATION', 'GT', '1')), 5], ['make it 2 hours', 'muda para 2 horas', PEG, held(120, is('PEG_DEVIATION', 'GT', '0.5')), 5],
    ['make it 3 hours', 'muda para 3 horas', RANGE, held(180, is('IN_RANGE', 'LT', '1')), 15], ['make it 10 minutes', 'muda para 10 minutos', RANGE, held(10, is('IN_RANGE', 'LT', '1')), 5], ['make it 3 percentage points', 'muda para 3 pontos percentuais', BETTER, held(1_440, is('BETTER_APY', 'GTE', '3', HERE)), 60],
    ['make it $1,000', 'muda para $1.000', IDLE, held(60, and(is('AVAILABLE_USD', 'GT', '1000'), is('BEST_APY', 'GT', '3', HERE))), 60], ['make it 5%', 'muda para 5%', IDLE, held(60, and(is('AVAILABLE_USD', 'GT', '500'), is('BEST_APY', 'GT', '5', HERE))), 60],
    ['only on weekdays', 'só em dias úteis', HEALTH, and(is('HEALTH_FACTOR', 'LT', '1.5'), WEEKDAYS), 15], ['check it every 5 minutes', 'verifica a cada 5 minutos', HEALTH, is('HEALTH_FACTOR', 'LT', '1.5'), 5],
    ['change my Aave Guardian to notify me when my LTV is above 70%', 'muda meu guardian da Aave para me avisar quando meu LTV estiver acima de 70%', HEALTH, is('LTV', 'GT', '70'), 15],
  ])('%s', (en, pt, current, root, every) => { for (const [text, language] of [[en, 'EN'], [pt, 'PT']] as const) { const done = edit(text, current, language); expect(done.ok, `${text} ${JSON.stringify(done)}`).toBe(true); if (!done.ok) return; expect(bare(done.value.expression.root), text).toEqual(root); expect(done.value.expression.checkEveryMinutes, text).toBe(every);
    expect(readGuardianExpression(done.value.expression, current.type), text).toEqual({ ok: true, expression: done.value.expression }); expect({ ...done.value, expression: null }, text).toEqual({ ...current, expression: null }); } });
  it('one of several figures changes in its place, and the days stay', () => {
    const both = settled('Notify me if my health factor is below 1.5 or my LTV is above 70%, only on weekdays'), done = edit('change the LTV to 75%', both); expect(done).toMatchObject({ ok: true }); if (done.ok) expect(bare(done.value.expression.root)).toEqual(and(or(is('HEALTH_FACTOR', 'LT', '1.5'), is('LTV', 'GT', '75')), WEEKDAYS));
  });
  it('"from 70% to 75%" says which of two numbers in the same unit it is', () => {
    const both = settled('Notify me if my LTV is above 70% or my distance to liquidation is below 20%'), done = edit('change it from 20% to 25%', both); expect(done.ok && bare(done.value.expression.root)).toEqual(or(is('LTV', 'GT', '70'), is('LIQUIDATION_DISTANCE', 'LT', '25')));
    const one = edit('muda de 1,5 para 1,8', HEALTH, 'PT'); expect(one.ok && bare(one.value.expression.root)).toEqual(is('HEALTH_FACTOR', 'LT', '1.8')); expect(edit('change it to 25%', both)).toMatchObject({ ok: false, missing: [{ code: 'WHICH' }] });
  });
  it('a fall keeps its side when only its size changes', () => { const done = edit('make it 30%', settled('Notify me if the TVL of my pool falls 20%')); expect(done.ok && bare(done.value.expression.root)).toEqual(is('POOL_TVL_USD', 'LTE', '-30', changed)); });
  it.each<readonly [text: string, current: GuardianSettled, code: GuardianQuestionCode]>([
    ['change it to 1.8', DISTANCE, 'PERCENT'], ['change it to 2%', BETTER, 'POINTS'], ['change it to 5', IDLE, 'WHICH'], ['raise it by 0.2', HEALTH, 'LEVEL'], ['change it to 0', HEALTH, 'VALUE'], ['make it 2 minutes', RANGE, 'TIME'], ['change it to prepare a rebalance', HEALTH, 'RECIPE'], ['change my pool Guardian to notify me when it is out of range', HEALTH, 'ONE_KIND'],
  ])('%s is asked, and nothing changes', (text, current, code) => { const done = edit(text, current); expect(done.ok, text).toBe(false); if (!done.ok) expect(done.missing.map(item => item.code), text).toEqual([code]); });
  it('the mode, what is prepared and how often it tells', () => {
    expect(edit('change it to prepare a rebalance', RANGE)).toMatchObject({ ok: true, value: { mode: 'PREPARE', recipe: { kind: 'REBALANCE', range: { kind: 'KEEP_WIDTH' }, slippageBps: 100 }, expression: RANGE.expression } });
    expect(edit('make it only monitor', at('LIQUIDITY', { mode: 'PREPARE', recipe: { kind: 'EXIT' } }))).toMatchObject({ ok: true, value: { mode: 'MONITOR', recipe: null } });
    expect(edit('only notify me once a day', HEALTH)).toMatchObject({ ok: true, value: { mode: 'NOTIFY', cooldownMinutes: 1_440, expression: HEALTH.expression } }); expect(edit('and tell me when it is back to normal', at('LENDING', { recovery: false }))).toMatchObject({ ok: true, value: { recovery: true } });
  });
  it('naming a Guardian to edit it changes nothing by itself', () => { const intent = guardianIntent('Edit my Aave Guardian')!; expect(saysNoChange(intent.draft!)).toBe(true); expect(saysNoChange(guardianIntent('Change my Aave Guardian to 1.8')!.draft!)).toBe(false); });
});
