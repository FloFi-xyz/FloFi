// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-POSITION-GUARDIAN-001 (P08, P09): FloFi's one question about a Guardian request, and the answer written into the request and read again. An answer never sets anything the words themselves could not.
import { describe, expect, it } from 'vitest';
import { GUARDIAN_METRICS, guardianMetrics, guardianPreset, guardianTypeText, GUARDIAN_TYPES, type GuardianMetric } from '../automations/guardian';
import type { Language } from '../i18n/language';
import { guardianDraft, guardianDrafts, guardianEdited, guardianSettled, type GuardianQuestion, type GuardianQuestionCode, type GuardianSettled } from './guardian-authoring';
import { guardianIntent, type GuardianContext } from './guardian-intent';
import { ASSETS, CHANGED, LENDING, LIQUIDITY, OPEN, OWNER, readingOf, SPOKEN } from './guardian-intent.corpus';
import { guardianAnswered, guardianQuestion, METRIC_PHRASES } from './guardian-question';

const LAST: GuardianContext['last'] = { ids: ['a', 'b', 'c'] };
const read = (text: string, language: Language = 'EN', last: GuardianContext['last'] = null) => { const intent = guardianIntent(text, { language, last }), drafts = intent?.draft ? guardianDrafts(text, intent, language) : []; return { intent, drafts, line: readingOf(intent, drafts), missing: drafts.flatMap(draft => draft.missing) }; };
const languageOf = (text: string): Language => /[ãçõéíáêóúâ]|\b(?:minha|meu|quando|crie|prepare um|uma?)\b/i.test(text) ? 'PT' : 'EN';

describe('one question, short, with what the words can mean', () => {
  type Row = readonly [message: string, code: GuardianQuestionCode, text: string, options: readonly string[], answers: Readonly<Record<string, string>>];
  const rows: readonly Row[] = [
    ['Create a Guardian', 'TYPE', 'What should FloFi watch?', GUARDIAN_TYPES.map(type => guardianTypeText(type, 'EN')), { 'Pool Guardian': 'CREATE LIQUIDITY all · price is out of range (start)', 'my loans': 'CREATE LENDING all · distance to liquidation is below 20% (start)', '3': 'CREATE STABLECOIN all · distance from its peg is above 0.5% at every check for 10 minutes (start)' }],
    ['Crie um guardian', 'TYPE', 'O que o FloFi deve acompanhar?', GUARDIAN_TYPES.map(type => guardianTypeText(type, 'PT')), { 'minhas pools': 'CREATE LIQUIDITY all · price is out of range (start)', 'Guardian de recompensas': 'CREATE REWARDS · fees to collect is above $20 (start)' }],
    ['Notify me if my LTV rises', 'VALUE', 'Which number for loan-to-value?', [], { '70%': 'CREATE LENDING · loan-to-value is at or above 70%', 'above 65%': 'CREATE LENDING · loan-to-value is above 65%', '70': 'CREATE LENDING ? PERCENT' }],
    ['Me avise se minha garantia cair', 'VALUE', 'Qual número para garantia?', [], { '$5.000': 'CREATE LENDING · collateral is at or below $5,000', 'abaixo de $4.000': 'CREATE LENDING · collateral is below $4,000' }],
    ['Notify me if my health factor drops by more than 20%', 'LEVEL', 'Which number for health factor?', [], { '1.5': 'CREATE LENDING · health factor is below 1.5', 'below 1.4': 'CREATE LENDING · health factor is below 1.4' }],
    ['Notify me if the interest rate on my loan rises by 2%', 'POINTS', 'Is 2% in percentage points?', ['2 percentage points'], { yes: 'CREATE LENDING · borrow rate rose by at least 2 percentage points', '3': 'CREATE LENDING · borrow rate rose by at least 3 percentage points', '1.5 points': 'CREATE LENDING · borrow rate rose by at least 1.5 percentage points' }],
    ['Me avise se a taxa do meu empréstimo subir 2%', 'POINTS', '2% são pontos percentuais?', ['2 pontos percentuais'], { sim: 'CREATE LENDING · borrow rate rose by at least 2 percentage points' }],
    ['Notify me if my LTV goes above 0.7', 'PERCENT', 'Do you mean 70%?', ['70%'], { yes: 'CREATE LENDING · loan-to-value is above 70%', '75%': 'CREATE LENDING · loan-to-value is above 75%' }],
    ['Notify me if my pool is worth less than 500', 'USD', 'How much is that in US dollars?', ['$500'], { dollars: 'CREATE LIQUIDITY · position value is below $500', '$600': 'CREATE LIQUIDITY · position value is below $600' }],
    ['Notify me if my collateral falls below €5000', 'USD', 'How much is that in US dollars?', [], { '$5400': 'CREATE LENDING · collateral is below $5,400' }],
    ['Me avise se minha dívida na Aave passar de $1,234', 'READING', 'Qual número é $1,234?', ['$1,234', '$1.234'], { '2': 'CREATE LENDING · Aave V3 · debt is above $1,234', '$1.234': 'CREATE LENDING · Aave V3 · debt is above $1,234' }],
    ['Notify me if my borrow rate is 5%', 'DIRECTION', 'Above or below 5%?', ['Above', 'Below'], { above: 'CREATE LENDING · borrow rate is above 5%', Below: 'CREATE LENDING · borrow rate is below 5%', 'above 6%': 'CREATE LENDING · borrow rate is above 6%' }],
    ['Notify me if my pool TVL 20%', 'DIRECTION', 'Up or down by 20%?', ['Up', 'Down'], { down: 'CREATE LIQUIDITY · pool TVL fell by at least 20%', Up: 'CREATE LIQUIDITY · pool TVL rose by at least 20%' }],
    ['Notify me if the rate on my Aave position goes above 5%', 'RATE', 'The loan rate or the deposit rate?', ['Loan rate', 'Deposit rate'], { loan: 'CREATE LENDING · Aave V3 · borrow rate is above 5%', deposit: 'CREATE YIELD · Aave V3 · APY is above 5%' }],
    ['Notify me if my stablecoins fall below $0.99', 'PEG', 'FloFi watches the distance from $1, up or down. More than 1%?', ['More than 1%'], { yes: 'CREATE STABLECOIN all · distance from its peg is above 1%', '2%': 'CREATE STABLECOIN all · distance from its peg is above 2%' }],
    ['Notify me if my health factor is below 1.5 or my LTV is above 70% for 2 hours', 'HOLD', 'Is “for 2 hours” about all of it, or only the last part?', ['All of it', 'Only the last part'],
      { both: 'CREATE LENDING · (health factor is below 1.5 or loan-to-value is above 70%) at every check for 2 hours', 'only the last one': 'CREATE LENDING · health factor is below 1.5 or (loan-to-value is above 70% at every check for 2 hours)' }],
    ['Notify me if my pool is out of range for 2 minutes', 'TIME', 'For how long, from 5 minutes to 7 days?', [], { '30 minutes': 'CREATE LIQUIDITY · price is out of range at every check for 30 minutes', 'two hours': 'CREATE LIQUIDITY · price is out of range at every check for 2 hours' }],
    ['Monitor my Aave loan and check it every 2 minutes', 'TIME', 'How often, from 5 minutes to 24 hours?', [], { '10 minutes': 'CREATE LENDING · Aave V3 · health factor is below 1.5 @10 (start)' }],
    ['Notify me if the TVL of my pool falls 20% in 24 hours', 'WINDOW', 'FloFi measures the change from its first check. Go on that way?', ['From the first check'], { ok: 'CREATE LIQUIDITY · pool TVL fell by at least 20%' }],
    ['Notify me if my health factor is below 1.5, my LTV is above 70%', 'GROUPING', 'Should all of these be true (and), or is any one of them enough (or)?', ['All of them (and)', 'Any of them (or)'], { any: 'CREATE LENDING · health factor is below 1.5 or loan-to-value is above 70%', all: 'CREATE LENDING · health factor is below 1.5 and loan-to-value is above 70%' }],
    ['Notify me when my health factor falls below 1.5 and when my LTV goes above 70%', 'GROUPING', 'Should all of these be true (and), or is any one of them enough (or)?', ['All of them (and)', 'Any of them (or)'], { any: 'CREATE LENDING · health factor is below 1.5 or loan-to-value is above 70%', 'All of them (and)': 'CREATE LENDING · health factor is below 1.5 and loan-to-value is above 70%' }],
    ['Notify me if my pool is out of range and my health factor is below 1.5', 'ONE_KIND', 'One Guardian watches one kind of position. Ask for one at a time.', ['One for each'], { yes: 'CREATE LIQUIDITY · price is out of range + LENDING · health factor is below 1.5' }],
    ['Notify me when I have more than 500 USDC or 1 ETH available', 'ONE_KIND', 'One Guardian counts one asset. Ask for one at a time.', [], {}],
    ['Monitor my Kamino position and tell me if my health factor drops below 1.5', 'NOT_STATED', 'Only Aave states a health factor. What should FloFi watch instead?', ['Distance to liquidation', 'Loan-to-value'],
      { 'Distance to liquidation': 'CREATE LENDING · Kamino Lend · distance to liquidation is below 20% (start)', '2': 'CREATE LENDING · Kamino Lend ? VALUE', 'my LTV goes above 70%': 'CREATE LENDING · Kamino Lend · loan-to-value is above 70%' }],
    ['Prepare a repayment when the LTV of my Kamino loan goes above 70%', 'TARGET', 'Until which LTV?', [], { '50': 'CREATE LENDING PREPARE · Kamino Lend · loan-to-value is above 70% → REPAY until LTV 50', '55%': 'CREATE LENDING PREPARE · Kamino Lend · loan-to-value is above 70% → REPAY until LTV 55' }],
    ['Prepare a workflow when my health factor falls below 1.5', 'RECIPE', 'What should FloFi prepare?', ['Repay part of the debt', 'Add collateral', 'Withdraw the deposit'], { repay: 'CREATE LENDING PREPARE · health factor is below 1.5 ? TARGET', '3': 'CREATE LENDING PREPARE · health factor is below 1.5 → WITHDRAW' }],
    ['Prepare a repayment when my health factor falls below 1.5', 'TARGET', 'Until which health factor or LTV?', [], { '2': 'CREATE LENDING PREPARE · health factor is below 1.5 → REPAY until HEALTH_FACTOR 2', '50%': 'CREATE LENDING PREPARE · health factor is below 1.5 → REPAY until LTV 50', 'until 1.8': 'CREATE LENDING PREPARE · health factor is below 1.5 → REPAY until HEALTH_FACTOR 1.8' }],
    ['Prepare a withdrawal of 50% when my health factor falls below 1.2', 'AMOUNT', 'FloFi works out the amount when you open the alert. Go on without 50%?', ['Go on without that'], { yes: 'CREATE LENDING PREPARE · health factor is below 1.2 → WITHDRAW' }],
    ['Prepare a conversion when my USDC loses its peg', 'CONVERT_TO', 'Convert into which coin?', ['USDT'], { 'to USDT': 'CREATE STABLECOIN PREPARE · USDC · distance from its peg is above 0.5% at every check for 10 minutes (start) → CONVERT ethereum solana' }],
    ['Prepare a rebalance with a 10% range when my pool leaves its range', 'WIDTH', 'Is 10% on each side of the price, or in total?', ['10% on each side', '10% in total'], { 'each side': 'CREATE LIQUIDITY PREPARE · price is out of range → REBALANCE 10% each side', 'in total': 'CREATE LIQUIDITY PREPARE · price is out of range → REBALANCE 5% each side', '7% on each side': 'CREATE LIQUIDITY PREPARE · price is out of range → REBALANCE 7% each side' }],
    ['Prepare a rebalance with 5% slippage when my pool goes out of range', 'SLIPPAGE', 'Which max price difference, from 0.01% to 3%?', [], { '0.5%': 'CREATE LIQUIDITY PREPARE · price is out of range → REBALANCE same width, 50 bps' }],
    ['Raise my liquidation alert by 0.2', 'LEVEL', 'Which number?', [], { '1.8': 'EDIT LENDING · to 1.8' }],
    ['Notify me if the APY of my pool falls below 10%', 'NOT_OFFERED', 'FloFi does not measure the yield of a pool.', [], {}], ['Notify me if my EURC loses its peg', 'NOT_OFFERED', 'FloFi only watches coins pegged to the US dollar.', [], {}],
  ];
  it.each(rows)('%s: %s', (message, code, text, options, answers) => {
    const language = languageOf(message), { missing } = read(message, language), ask = guardianQuestion(message, missing, language)!;
    expect(ask).toMatchObject({ question: { code }, text }); expect(ask.choices.map(choice => choice.label)).toEqual(options); expect(ask.text.length).toBeLessThan(90);
    for (const [answer, reading] of Object.entries(answers)) { const next = guardianAnswered(message, missing, answer, language); expect(next, answer).not.toBeNull(); expect(read(next!, language).line, `${answer}: ${next}`).toBe(reading); }
  });
  it('nothing is asked of a whole request', () => { expect(guardianQuestion('Watch my pool', read('Watch my pool').missing, 'EN')).toBeNull(); expect(guardianAnswered('Watch my pool', [], 'yes', 'EN')).toBeNull(); });
});

describe('an option is one more reading of the same request', () => {
  const ALL = [...OWNER, ...LENDING, ...LIQUIDITY, ...ASSETS, ...OPEN, ...CHANGED, ...SPOKEN].flatMap(([en, pt]) => [...en ? [[en, 'EN'] as const] : [], ...pt ? [[pt, 'PT'] as const] : []]);
  it('each leads to a request FloFi still reads, without that question, and with every number that was there', () => {
    let pressed = 0;
    for (const [text, language] of ALL) { const { missing } = read(text, language), ask = guardianQuestion(text, missing, language);
      for (const { label, request } of ask?.choices ?? []) { const next = read(request, language); pressed++; expect(next.intent, `${text} [${label}] ${request}`).not.toBeNull(); expect(next.missing.map(item => item.code), `${text} [${label}] ${request}`).not.toContain(ask!.question.code); expect(guardianAnswered(text, missing, label, language), label).toBe(request); } }
    expect(pressed).toBeGreaterThan(50);
  });
  it('a request, an unrelated word or nothing at all is no answer', () => {
    const text = 'Notify me if my LTV rises', { missing } = read(text);
    for (const answer of ['', '  ', 'banana', 'show my Guardians', 'pause my Guardians', 'what is LTV?', 'notify me when ETH falls below $3,000', 'swap 10 USDC to ETH', 'USDC', '70% and 80%']) expect(guardianAnswered(text, missing, answer, 'EN'), answer).toBeNull();
  });
});

describe('an edit that leaves something open', () => {
  const settled = (text: string): GuardianSettled => guardianSettled(guardianDraft(text, guardianIntent(text)!)!)!;
  const edited = (text: string, current: GuardianSettled) => { const said = guardianDraft(text, { op: 'EDIT', types: [current.type] })!; return guardianEdited(current, said); };
  it.each<readonly [text: string, current: GuardianSettled, asked: string, answer: string, value: string]>([
    ['change it to 1.8', { ...settled('Watch my loans') }, 'Do you mean 1.8%?', 'yes', '1.8'], ['change it to 2%', { ...settled('Create a Yield Guardian') }, 'Is 2% in percentage points?', '2 percentage points', '2'], ['raise it by 0.2', settled('Notify me if my health factor falls below 1.5'), 'Which number?', '1.7', '1.7'],
    ['change it to 80%', settled('Notify me if my LTV is above 70% or my distance to liquidation is below 20%'), 'Which number should change?', 'LTV', '80'],
  ])('%s', (text, current, asked, answer, value) => {
    const first = edited(text, current); expect(first.ok).toBe(false); if (first.ok) return;
    expect(guardianQuestion(text, first.missing, 'EN')?.text).toBe(asked); const next = guardianAnswered(text, first.missing, answer, 'EN')!, done = edited(next, current); expect(done.ok, next).toBe(true); if (done.ok) expect(JSON.stringify(done.value.expression)).toContain(`"value":"${value}"`);
  });
});

describe('an edit that asks for another kind', () => {
  it('says that a Guardian keeps its type', () => { expect(guardianQuestion('make it about my pool', [{ code: 'ONE_KIND', at: 0, end: 0 }], 'EN')).toMatchObject({ text: 'A Guardian keeps its type. Create a new one instead.', choices: [] }); });
});
describe('the words FloFi writes', () => {
  it('each figure is named so that it is found again, and no other of its kind is', () => {
    const missing = GUARDIAN_METRICS.filter(metric => !METRIC_PHRASES[metric]); expect(missing).toEqual<GuardianMetric[]>(['IN_RANGE', 'MARKET_APY', 'BETTER_APY']);
    for (const type of GUARDIAN_TYPES) for (const metric of guardianMetrics(type)) for (const [i, language] of (['EN', 'PT'] as const).entries()) { const phrase = METRIC_PHRASES[metric]?.[i]; if (!phrase) continue;
      const text = language === 'EN' ? `change it to 5 ${phrase}` : `muda para 5 ${phrase}`, said = guardianDraft(text, { op: 'EDIT', types: [type] }, language), named = said?.change?.metrics.filter(item => guardianMetrics(type).includes(item)) ?? [];
      expect(named, `${type} ${text}`).toContain(metric); expect(named.filter(item => item !== metric && !(item.startsWith('AVAILABLE') && metric.startsWith('AVAILABLE')) && !(item === 'BETTER_APY' || item === 'MARKET_APY')), `${type} ${text}`).toEqual([]); }
  });
  it('says every code in both languages, even one that cannot be answered in a word', () => {
    const codes: readonly GuardianQuestionCode[] = ['TYPE', 'VALUE', 'POINTS', 'PERCENT', 'USD', 'READING', 'DIRECTION', 'LEVEL', 'RATE', 'PEG', 'HOLD', 'TIME', 'WINDOW', 'TIMES', 'GROUPING', 'TOO_MANY', 'ONE_KIND', 'RECIPE', 'AMOUNT', 'TARGET', 'CONVERT_TO', 'WIDTH', 'SLIPPAGE', 'WHICH', 'NOT_STATED', 'NOT_OFFERED'];
    for (const code of codes) { const question: GuardianQuestion = { code, at: 0, end: 0 }, en = guardianQuestion('change it to 5', [question], 'EN')!.text, pt = guardianQuestion('muda para 5', [question], 'PT')!.text; expect(en, code).not.toBe(''); expect(pt, code).not.toBe(en); expect(`${en}${pt}`, code).not.toMatch(/\{\d\}|—|\bbest\b|\bsafe\b|\boptimal\b|melhor|segur[oa]/i); }
  });
  it('the starting points of FloFi never appear as an option: a number is the person\'s to give', () => {
    const starts = GUARDIAN_TYPES.flatMap(type => JSON.stringify(guardianPreset(type).expression).match(/"value":"([^"]+)"/g) ?? []); expect(starts.length).toBeGreaterThan(5);
    for (const text of ['Notify me if my LTV rises', 'Notify me if my collateral falls', 'Prepare a repayment when my health factor falls below 1.5']) expect(guardianQuestion(text, read(text).missing, 'EN')!.choices, text).toEqual([]);
    expect(read('change it to 1.8', 'EN', LAST).line).toBe('EDIT it · to 1.8');
  });
});
