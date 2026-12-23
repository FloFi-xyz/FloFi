// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001: every reason nothing was prepared, and everything a prepared workflow does not do, has its words in both languages: a plain sentence, no code, no promise and
 * no opinion about a choice.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { portuguese } from '../i18n/pt';
import { portugueseGuardianPrepare } from '../i18n/pt-guardian-prepare';
import { amountsWords, amountWords, decimalWords, GUARDIAN_LIMIT_CODES, GUARDIAN_PREPARE_CODES, guardianLimitText, guardianPrepareText, isGuardianPrepareCode, openingRefusal, pairWords, preparedFigure, preparedStep, rangeWords, type FigureWords, type StepWords } from './guardian-prepare-text';

const SRC = fileURLToPath(new URL('..', import.meta.url)), USDC = { symbol: 'USDC', decimals: 6 }, WETH = { symbol: 'WETH', decimals: 18 };
const OPINION = /\b(?:best|optimal|safe|safest|profitable|recommend\w*|guarantee\w*|melhor|melhores|ótim[oa]|ideal|segur[oa]|lucrativ[oa]|recomend\w*)\b/i;

describe('the words of a refusal and of a limit', () => {
  const all = [...GUARDIAN_PREPARE_CODES.map(code => [code, guardianPrepareText(code, 'EN'), guardianPrepareText(code, 'PT')] as const), ...GUARDIAN_LIMIT_CODES.map(code => [code, guardianLimitText(code, 'EN')!, guardianLimitText(code, 'PT')!] as const)];
  it.each(all)('%s is one plain sentence in each language', (_code, en, pt) => {
    expect(pt).not.toBe(en);
    for (const text of [en, pt]) { expect(text).toMatch(/^[A-ZÀ-Ú].*\.$/); expect(text).not.toMatch(/[—–]|[A-Z]+_[A-Z]+|\{|!/); expect(text).not.toMatch(OPINION); expect(text.length).toBeLessThan(140); }
  });
  it('has a code of its own for each, and one translation for each sentence', () => {
    expect(new Set(all.map(([, en]) => en)).size).toBe(all.length);
    // The Portuguese file holds these sentences and nothing else.
    expect(Object.keys(portugueseGuardianPrepare).sort()).toEqual(all.map(([, en]) => en).sort());
    for (const [en, pt] of Object.entries(portugueseGuardianPrepare)) expect(portuguese[en], en).toBe(pt);
  });
  it('takes no sentence another area already translates in another way', () => {
    const others = readdirSync(join(SRC, 'i18n')).filter(name => /^pt-.*\.ts$/.test(name) && !name.endsWith('.test.ts') && name !== 'pt-guardian-prepare.ts').map(name => readFileSync(join(SRC, 'i18n', name), 'utf8')).join('\n');
    for (const en of Object.keys(portugueseGuardianPrepare)) expect(others.includes(`'${en}':`) || others.includes(`"${en}":`), en).toBe(false);
  });
  it('never shows a code nobody knows', () => {
    expect([isGuardianPrepareCode('GUARDIAN_PREPARE_EMODE'), isGuardianPrepareCode('constructor'), isGuardianPrepareCode('UNISWAP_X')]).toEqual([true, false, false]);
    expect(guardianPrepareText('UNISWAP_SOMETHING', 'EN')).toBe(guardianPrepareText('GUARDIAN_PREPARE_UNAVAILABLE', 'EN'));
    expect([guardianLimitText('toString', 'EN'), guardianLimitText('GUARDIAN_LIMIT_NEW', 'PT')]).toEqual([null, null]);
  });
});

describe('opening a prepared workflow', () => {
  it('never takes the place of a workflow that is being executed, waits for its owner, or has steps nobody ran', () => {
    const asked = (standing: Parameters<typeof openingRefusal>[0]['standing'], steps = true, executing = false) => openingRefusal({ executing, standing, steps, settingUp: false });
    expect([asked(null, true, true), asked('SETTLING'), asked('WALLET')]).toEqual(['POSITION_WORKFLOW_EXECUTING', 'POSITION_WORKFLOW_EXECUTING', 'POSITION_WORKFLOW_EXECUTING']);
    // A withdrawal that landed while its supply is still to be signed; a draft.
    expect([asked('OPEN'), asked(null)]).toEqual(['GUARDIAN_PREPARE_WORKFLOW_UNFINISHED', 'GUARDIAN_PREPARE_WORKFLOW_UNFINISHED']);
    expect(guardianPrepareText('GUARDIAN_PREPARE_WORKFLOW_UNFINISHED', 'PT')).toContain('ficou como está');
    // An empty Canvas, and one whose workflow ran to its end: step 2 of a rebalance opens where step 1 ended.
    expect([asked(null, false), asked('ENDED')]).toEqual([null, null]);
  });
  it('never drops a card that is being set up, on an empty Canvas or beside a workflow that ran to its end', () => {
    const asked = (standing: 'ENDED' | null, steps: boolean) => openingRefusal({ executing: false, standing, steps, settingUp: true });
    expect([asked(null, false), asked('ENDED', true)]).toEqual(['GUARDIAN_PREPARE_WORKFLOW_UNFINISHED', 'GUARDIAN_PREPARE_WORKFLOW_UNFINISHED']);
    // The page counts the card being set up, the batch being filled in and the cards drafted behind them: none of them is a step yet.
    expect(readFileSync(join(SRC, 'components/app-shell.tsx'), 'utf8')).toContain('openingRefusal({ executing: editingPaused, standing, steps: composerActions(state.workflow).length > 0, settingUp: Boolean(actionSetup || batchSetup || queuedSetups.length) })');
  });
});

describe('the words of a step and of a figure', () => {
  const STEPS: readonly StepWords[] = ['REPAY', 'ADD_COLLATERAL', 'WITHDRAW', 'SUPPLY', 'BRIDGE', 'SWAP', 'COLLECT', 'EXIT', 'CLOSE', 'OPEN'];
  const FIGURES: readonly FigureWords[] = ['AMOUNT', 'HEALTH_NOW', 'HEALTH_AFTER', 'LTV_NOW', 'LTV_AFTER', 'DEBT_LEFT', 'DEPOSIT_LEFT', 'NEEDED', 'HELD', 'MISSING', 'FEES', 'RETURNS', 'DELIVERED', 'PRICE_NOW', 'OLD_RANGE', 'NEW_RANGE', 'SWAPPED', 'BOUGHT', 'DEPOSITED', 'LEFT',
    'SLIPPAGE', 'FLOFI_FEE', 'RATE_NOW', 'RATE_THERE', 'KEPT_FOR_FEES', 'KEPT', 'COMMITTED'];
  it('fill every part in both languages', () => {
    for (const step of STEPS) { const { EN, PT } = preparedStep(step, 'a', 'b', 'c', 'd'); expect(EN, step).not.toMatch(/\{|undefined/); expect(PT, step).not.toMatch(/\{|undefined/); expect(PT, step).not.toBe(EN); expect(`${EN} ${PT}`, step).not.toMatch(OPINION); }
    for (const label of FIGURES) { const figure = preparedFigure(label, '1', 'EXACT'); expect(figure, label).toMatchObject({ kind: 'EXACT', value: { EN: '1', PT: '1' } }); expect(figure.label.EN.length, label).toBeGreaterThan(2); expect(`${figure.label.EN} ${figure.label.PT}`, label).not.toMatch(OPINION); }
    // A part that itself has a brace is a value, never another part.
    expect(preparedStep('SWAP', '{1}', 'x').EN).toBe('Swap {1} for x');
  });
  it('write an amount, a rate and a range as each language does', () => {
    expect(amountWords(1_234_500_000n, USDC)).toEqual({ EN: '1,234.5 USDC', PT: '1.234,5 USDC' });
    expect(amountsWords([{ units: 0n, token: WETH }, { units: 5_000_000n, token: USDC }])).toEqual({ EN: '5 USDC', PT: '5 USDC' });
    expect(amountsWords([{ units: 10n ** 17n, token: WETH }, { units: 5_250_000n, token: USDC }])).toEqual({ EN: '0.1 WETH + 5.25 USDC', PT: '0,1 WETH + 5,25 USDC' });
    // Nothing of both is said once.
    expect(amountsWords([{ units: 0n, token: WETH }, { units: 0n, token: USDC }]).EN).toBe('0 WETH');
    expect(decimalWords('4.0025', '%')).toEqual({ EN: '4.0025%', PT: '4,0025%' });
    expect(pairWords({ base: 'WETH', quote: 'USDC' })).toEqual({ EN: 'USDC per WETH', PT: 'USDC por WETH' });
    expect(rangeWords({ lower: '2710.82', upper: '3310.97', base: 'WETH', quote: 'USDC' })).toEqual({ EN: '2710.82 to 3310.97 USDC per WETH', PT: '2710,82 a 3310,97 USDC por WETH' });
  });
});
