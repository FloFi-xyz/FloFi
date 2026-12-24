// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-AI-ORCHESTRATION-001: a Guardian call on Telegram. The fields are used as they are, in a link the owner confirms in FloFi, and what the person has is read under the grant of the chat or not at
// all. The arguments are scripted; no model is asked.
import { describe, expect, it, vi } from 'vitest';
import type { Language } from '../i18n/language';
import { EVM_A, guardianId, guardianRule, guardiansView, guardianView, minutesAgo, NOW, poolTarget, reading, report, ruleId, SOL_A, target } from '../test-utils/guardian-fixture';
import { GUARDIAN_RECALL, guardianAnswer, guardianCallHere, readsGuardians, type GuardianAnswer, type GuardianThread } from './guardian-channel';
import { GUARDIANS_PAGE, readGuardianLink } from './guardian-link';
import { readGuardianCall } from './guardian-spec';
import type { GuardianRule } from './guardian-view';

const loan = guardianRule(EVM_A, 'b', guardianView('LENDING', { attention: 'ALERT', report: report([target({ alerted: true, readings: [reading('HEALTH_FACTOR', '1.4213', 'TRUE')] })]) }));
const pool = guardianRule(EVM_A, 'c', guardianView('LIQUIDITY', { id: guardianId('b'), report: report([poolTarget()]) }), { name: 'WETH pool' }), deposits = guardianRule(SOL_A, 'd', guardianView('YIELD', { id: guardianId('c') }), { name: 'Rates', state: 'PAUSED' });
const ALL = [loan, pool, deposits];
/** One call, as a chat with a grant (or without one) answers it. */
async function here(words: string, args: unknown, options: { grant?: false; language?: Language; rules?: readonly GuardianRule[]; thread?: GuardianThread | null } = {}) {
  const read = readGuardianCall(args); if (!read.ok) throw new Error(`${words}: ${read.code} ${read.field}`);
  const language = options.language ?? 'EN', thread = options.thread ?? null, intent = guardianCallHere(read.call, [words], thread, language), view = vi.fn(async () => ({ ok: true as const, value: guardiansView(options.rules ?? ALL) }));
  const histories = vi.fn(async (rules: readonly GuardianRule[]) => rules.map(rule => ({ ok: true as const, value: { rule, occurrences: [], entries: [{ at: minutesAgo(5), outcome: 'TRIGGERED', occurrenceId: null, observation: null, detail: null, targets: rule.guardian?.report?.targets ?? [] }, { at: minutesAgo(60 * 24 * 9), outcome: 'AUTOMATION_CREATED', occurrenceId: null, observation: null, detail: null }] } })));
  const answer: GuardianAnswer = await guardianAnswer(words, intent, options.grant === false ? null : { view, histories }, thread, language, Date.parse(NOW));
  return { ...answer, intent, view, text: answer.messages.map(message => message.text).join('\n---\n'), opened: answer.messages.map(message => readGuardianLink((message.link?.path ?? '').slice(GUARDIANS_PAGE.length))) };
}
const shown: GuardianThread = { key: 'k', ids: [ruleId('b'), ruleId('c'), ruleId('d')], types: ['LENDING', 'LIQUIDITY', 'YIELD'] };

describe('a new one is a link with everything that was named', () => {
  it.each<readonly [string, object, object]>([
    ['quiero que me avises si mi LTV sube de setenta por ciento', { type: 'LENDING', conditions: [{ metric: 'LTV', comparison: 'GT', threshold: '70', said: 'setenta por ciento' }] }, { mode: 'NOTIFY', expression: { root: { metric: 'LTV', comparison: 'GT', value: '70' } } }],
    ['me avisa se o emprestimo na aave cair de 1,35 por meia hora', { type: 'LENDING', protocols: ['Aave V3'], conditions: [{ metric: 'HEALTH_FACTOR', comparison: 'LT', threshold: '1.35' }], sustainedMinutes: 30 }, { scope: { protocols: ['Aave V3'] }, expression: { root: { op: 'SUSTAINED', minutes: 30, node: { value: '1.35' } } } }],
    ['só registra minha pool, e prepara o rebalance com 5% de cada lado', { type: 'LIQUIDITY', prepare: { step: 'REBALANCE', rangePercent: '5' } }, { mode: 'PREPARE', recipe: { kind: 'REBALANCE', range: { percent: '5' } } }],
  ])('%s', async (words, guardian, draft) => {
    const said = await here(words, { op: 'CREATE', guardians: [guardian] }, { grant: false }); expect(said).toMatchObject({ outcome: 'GUARDIAN_LINK', held: false, thread: null }); expect(said.opened).toMatchObject([{ kind: 'DRAFT', draft }]); expect(said.text).not.toContain('Check the numbers'); expect(said.view).not.toHaveBeenCalled();
  });
  it('one form for each, a number that is not the person\'s said to be so, and what a link has no place for left to the form', async () => {
    const two = await here('monitora tudo', { op: 'CREATE', guardians: [{ type: 'LENDING' }, { type: 'LIQUIDITY' }] }, { language: 'PT' }); expect(two.opened).toMatchObject([{ draft: { type: 'LENDING' } }, { draft: { type: 'LIQUIDITY' } }]); expect(two.text).toContain('Esta condição é um ponto de partida.');
    const invented = await here('me dá um toque', { op: 'CREATE', guardians: [{ type: 'LENDING', conditions: [{ metric: 'HEALTH_FACTOR', comparison: 'LT', threshold: '9' }] }] }); expect(invented.opened).toMatchObject([{ draft: { expression: { root: { value: '9' } } } }]); expect(invented.text).toContain('Condition: health factor is below 9'); expect(invented.text).toContain('Check the numbers in the form: some are not in your messages.');
    expect((await here('chama de Casa, em todas as carteiras, sem telegram', { op: 'CREATE', guardians: [{ type: 'LENDING', name: 'Casa', wallets: 'ALL', telegram: false }] }, { language: 'PT' })).text).toContain('Defina no formulário: o nome, os avisos no Telegram, as carteiras.');
  });
});

describe('a change is a link, and what is private is read under the grant alone', () => {
  it('names the Guardian, says what would change, and carries exactly that', async () => {
    const said = await here('bota 1.8 e no máximo um por dia', { op: 'EDIT', which: { ref: 'MATCHING' }, where: { types: ['LENDING'] }, set: { threshold: { value: '1.8', unit: 'RATIO' }, cooldownMinutes: 1_440, timesSaid: { cooldownMinutes: 'um por dia' } } });
    expect(said.held).toBe(true); expect(said.opened).toMatchObject([{ kind: 'CHANGE', op: 'EDIT', ruleId: ruleId('b'), edit: { cooldownMinutes: 1_440, expression: { root: { value: '1.8' } } } }]);
    expect(said.text).toBe('To change “My loan”, confirm in FloFi. It stays as it is until then.\nCondition: health factor is below 1.5 → health factor is below 1.8\nNotify again after: 6 hours → 1 day');
  });
  it('a number that fits no figure of it is said, and the form opens without it', async () => {
    const said = await here('make it $100', { op: 'EDIT', which: { ref: 'MATCHING' }, where: { types: ['LENDING'] }, set: { threshold: { value: '100', unit: 'USD' } } }); expect(said.opened).toEqual([{ kind: 'CHANGE', op: 'EDIT', ruleId: ruleId('b'), edit: null }]); expect(said.text).toContain('\nWhich number for health factor?');
    expect((await here('uns 2', { op: 'EDIT', which: { ref: 'MATCHING' }, where: { types: ['LENDING'] }, set: { threshold: { value: '2.4', unit: 'RATIO' }, name: 'uns 2' } })).text).toContain('Check the numbers in the form: some are not in your messages.\nSet in the form: its name.');
  });
  it('"it", places, all and all but some mean the ones shown last, or the ones described', async () => {
    const about = async (which: object, more: object = {}, thread: GuardianThread | null = shown) => (await here('x', { op: 'PAUSE', which, ...more }, { thread })).text;
    expect(await about({ ref: 'PLACES', places: [2] })).toContain('To pause “WETH pool”'); expect(await about({ ref: 'SHOWN' }, {}, { ...shown, focus: ruleId('b') })).toContain('To pause “My loan”'); expect(await about({ ref: 'MATCHING' }, { where: { types: ['LIQUIDITY'] } })).toContain('To pause “WETH pool”');
    const rest = await about({ ref: 'ALL', except: { types: ['LIQUIDITY'], places: [3] } }); expect(rest).toContain('To pause “My loan”'); expect(await about({ ref: 'ALL' })).toMatch(/My loan[\s\S]*WETH pool/); expect(await about({ ref: 'PLACES', places: [7] })).toBe('There is no number 7 in that list.');
    expect(await about({ ref: 'SHOWN' }, { where: { types: ['LENDING'] } }, null), 'nothing was shown: the description says which').toContain('To pause “My loan”');
  });
  it('without a grant nothing is read and nothing is named, whatever the call says', async () => {
    for (const args of [{ op: 'PAUSE', which: { ref: 'ALL' } }, { op: 'EDIT', which: { ref: 'SHOWN' }, set: { mode: 'MONITOR' } }, { op: 'DISMISS' }]) { const said = await here('x', args, { grant: false, thread: shown }); expect(said).toMatchObject({ outcome: 'GUARDIAN_LINK', text: 'A Guardian is changed in FloFi, on the Agents page. Nothing was changed here.', held: false }); expect(said.view).not.toHaveBeenCalled(); expect(readsGuardians(said.intent)).toBe(false); }
    for (const op of ['LIST', 'ATTENTION', 'STATUS', 'HISTORY']) { const said = await here('x', { op }, { grant: false }); expect(readsGuardians(said.intent)).toBe(true); expect(said.outcome).toBe('GUARDIANS_NOT_HERE'); }
    expect(GUARDIAN_RECALL).not.toMatch(/My loan/);
  });
  it('a step to prepare is a link too, and its goal is written beside it', async () => {
    expect((await here('prepara o pagamento até 1,8', { op: 'PREPARE', prepare: { step: 'REPAY', untilMetric: 'HEALTH_FACTOR', until: '1.8' } }, { language: 'PT' })).text).toBe('Abra “My loan” no FloFi para preparar o fluxo.\nPagar o empréstimo (Até: fator de saúde 1,8)');
    expect((await here('x', { op: 'PREPARE', prepare: { step: 'REPAY', untilMetric: 'LTV', until: '50' } }, { rules: [pool] })).text).toBe('Open the Guardian or the position in FloFi to prepare the workflow.\nRepay the loan (Until: loan-to-value 50%)\nCheck the numbers in the form: some are not in your messages.');
    expect((await here('x', { op: 'PREPARE', prepare: { step: 'WITHDRAW' } }, { grant: false })).text).toBe('Open the Guardian or the position in FloFi to prepare the workflow.\nWithdraw the deposit');
  });
  it('the history can be only its alerts, or only of some days', async () => {
    const past = async (more: object) => (await here('x', { op: 'HISTORY', which: { ref: 'PLACES', places: [1] }, ...more }, { thread: shown })).text; expect(await past({})).toContain('Created'); expect(await past({ alertsOnly: true })).not.toContain('Created'); expect(await past({ days: 2 })).not.toContain('Created'); expect(await past({ alertsOnly: true })).toContain('1.42');
  });
});

describe('a link holds what was asked of this Guardian, and nothing in the place of it', () => {
  type Root = NonNullable<GuardianRule['guardian']>['expression']['root'];
  const is = (id: string, metric: string, comparison: string, value: string, more: object = {}) => ({ op: 'IS', id, metric, comparison, value, ...more }) as unknown as Root, of = (type: Parameters<typeof guardianView>[0], root: Root, more: object = {}) => [guardianRule(EVM_A, 'b', guardianView(type, { expression: { version: 1, checkEveryMinutes: 15, root }, ...more }))];
  const edit = async (words: string, rules: readonly GuardianRule[], set: object, language: Language = 'EN') => { const said = await here(words, { op: 'EDIT', which: { ref: 'MATCHING' }, set }, { rules, language }); return { text: said.text, edit: (said.opened[0] as { edit?: unknown } | null)?.edit ?? null }; };
  it('of an edit: the figure, the side, the whole condition and the values of the step', async () => {
    const debt = { metric: 'DEBT_USD', value: '10000', unit: 'USD' }, collateral = is('c1', 'COLLATERAL_USD', 'LT', '5000'), either = { op: 'OR', id: 'o1', nodes: [is('c1', 'HEALTH_FACTOR', 'LT', '1.5'), is('c2', 'LTV', 'GT', '70')] } as unknown as Root;
    const side = await edit('dívida, 10000', of('LENDING', collateral), { threshold: debt }, 'PT'); expect(side.edit).toBeNull(); expect(side.text).toContain('Acima ou abaixo de $10.000?');
    // The part that fits goes with the link, and the one that does not is said.
    const partly = await edit('debt 10000, once a day', of('LENDING', either), { threshold: debt, cooldownMinutes: 1_440 }); expect(partly.text).toContain('This Guardian has no number for debt. Say the whole new condition.'); expect(partly.edit).toMatchObject({ cooldownMinutes: 1_440 }); expect(JSON.stringify(partly.edit)).not.toContain('10000');
    expect((await edit('sube 30%', of('LIQUIDITY', is('c1', 'POOL_TVL_USD', 'LTE', '-20', { change: true })), { threshold: { comparison: 'GTE', value: '30', unit: 'PERCENT' } })).edit).toMatchObject({ expression: { root: { comparison: 'GTE', value: '30' } } });
    expect((await edit('only health, 1.4', of('LENDING', either), { conditions: [{ metric: 'HEALTH_FACTOR', comparison: 'LT', threshold: '1.4' }] })).edit).toMatchObject({ expression: { root: { op: 'IS', metric: 'HEALTH_FACTOR', value: '1.4' } } });
    const own = { kind: 'REBALANCE', range: { kind: 'PERCENT', percent: '5' }, slippageBps: 100 }; expect((await edit('slippage 0.5%', of('LIQUIDITY', is('c1', 'IN_RANGE', 'LT', '1'), { mode: 'PREPARE', recipe: own }), { prepare: { step: 'REBALANCE', slippagePercent: '0.5' } })).edit).toMatchObject({ recipe: { ...own, slippageBps: 50 } });
  });
  it('the one shown is the one meant, the ones set apart are not, and a number read in their words is beside them', async () => {
    const other = { ...loan, ruleId: ruleId('e'), name: 'Other loan', guardian: { ...loan.guardian!, id: guardianId('e') } }, thread: GuardianThread = { key: 'k', ids: [ruleId('e')], focus: ruleId('e'), types: ['LENDING'] };
    expect((await here('pausa esse', { op: 'PAUSE', which: { ref: 'SHOWN' }, where: { types: ['LENDING'] } }, { rules: [loan, other], thread })).opened).toEqual([{ kind: 'CHANGE', ruleId: ruleId('e'), op: 'PAUSE' }]);
    expect((await here('all but usdc and weth', { op: 'DELETE', which: { ref: 'ALL', except: { assets: ['USDC', 'WETH'] } } }, { rules: [pool, deposits] })).opened).toEqual([{ kind: 'CHANGE', ruleId: ruleId('d'), op: 'DELETE' }]);
    const said = await here('avísame si mi LTV sube de setenta por ciento', { op: 'CREATE', guardians: [{ type: 'LENDING', conditions: [{ metric: 'LTV', comparison: 'GT', threshold: '70', said: 'setenta por ciento' }] }] }, { grant: false }); expect(said.text).toContain('“setenta por ciento” → 70%'); expect(said.text).not.toContain('Check the numbers');
    expect((await here('termina o rebalanceamento', { op: 'PREPARE', continueRebalance: true }, { rules: [loan] })).text, 'a loan is no pool').not.toContain(loan.name);
  });
});
