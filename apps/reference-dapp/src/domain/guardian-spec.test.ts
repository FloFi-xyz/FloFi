// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-AI-ORCHESTRATION-001: the one reader of a Guardian call and the builder behind it. What a model sends is scripted here: these say what FloFi does with typed arguments, whole or not, and
// never how often a model gets them right.
import { describe, expect, it } from 'vitest';
import { AUTHORED_METRICS, GUARDIAN_RECIPES, GUARDIAN_TYPES, guardianMetrics, guardianPreset, readGuardianExpression } from '../automations/guardian';
import { guardianEdited, guardianSettled } from './guardian-authoring';
import { guardianEditedBy, GUARDIAN_CALL_OPS, guardianChangeOf, guardianCondition, guardianRecipe, guardianSaidOf, guardianStarts, guardianUnsaid, quotes, readGuardianCall, type GuardianAsk, type GuardianCall, type GuardianSet } from './guardian-spec';

const call = (value: unknown): GuardianCall => { const read = readGuardianCall(value); if (!read.ok) throw new Error(JSON.stringify(read)); return read.call; };
const no = (value: unknown): readonly [string, string] => { const read = readGuardianCall(value); if (read.ok) throw new Error(`read: ${JSON.stringify(read.call)}`); expect(read.detail, 'the model is told what to do').toMatch(/\S/); return [read.code, read.field]; };
const create = (guardian: object) => ({ op: 'CREATE', guardians: [guardian] }), first = (value: unknown): GuardianAsk => { const read = call(value); if (read.op !== 'CREATE') throw new Error('expected CREATE'); return read.guardians[0]!; };
const said = (ask: GuardianAsk) => { const made = guardianSaidOf(ask); if (!made.ok) throw new Error(made.code); return made.value; };
const HF = { metric: 'HEALTH_FACTOR', comparison: 'LT', threshold: '1.35' } as const;

describe('a call', () => {
  it('is read whole, in FloFi\'s own spelling, and what a model fills with nothing is what it left out', () => {
    expect(call({ op: 'LIST', which: null, where: { types: [], networks: ['BASE'], protocols: ['aave v3'], assets: ['usdc', 'USDC'], state: '' } })).toEqual({ op: 'LIST', where: { networks: ['base'], protocols: ['Aave V3'], assets: ['USDC'] } });
    expect(call({ op: 'HISTORY', days: '7', alertsOnly: true })).toEqual({ op: 'HISTORY', days: 7, alertsOnly: true });
    expect(first(create({ type: 'LENDING', conditions: [{ metric: 'HEALTH_FACTOR', comparison: 'LT', threshold: 1.5, sinceFirstCheck: false }], sustainedMinutes: 30 }))).toEqual({ type: 'LENDING', conditions: [{ metric: 'HEALTH_FACTOR', comparison: 'LT', threshold: '1.5' }], sustainedMinutes: 30 });
    expect(call({ op: 'EDIT', which: { ref: 'SHOWN' }, set: {} })).toEqual({ op: 'EDIT', which: { ref: 'SHOWN' } });
    expect(call({ op: 'DISMISS' })).toEqual({ op: 'DISMISS' });
    for (const op of ['LIST', 'ATTENTION', 'STATUS']) expect(call({ op })).toEqual({ op });
  });
  it.each<readonly [string, unknown, string, string]>([
    ['nothing', null, 'CALL_INVALID', 'arguments'], ['no operation', {}, 'OP_INVALID', 'op'], ['one that is not', { op: 'CONFIRM' }, 'OP_INVALID', 'op'],
    ['a field nobody reads', { op: 'CREATE', guardians: [{ type: 'LENDING' }], value: '1.35' }, 'FIELD_UNKNOWN', 'value'],
    ['a field of another operation', { op: 'LIST', days: 7 }, 'FIELD_NOT_TAKEN', 'days'],
    ['a change of nobody in particular', { op: 'PAUSE' }, 'WHICH_REQUIRED', 'which'], ['one without how it was pointed at', { op: 'EDIT', which: { places: [2] }, set: { mode: 'MONITOR' } }, 'WHICH_REQUIRED', 'which.ref'],
    ['places without a number', { op: 'PAUSE', which: { ref: 'PLACES' } }, 'PLACES_REQUIRED', 'which.places'], ['a place that is none', { op: 'PAUSE', which: { ref: 'PLACES', places: [0] } }, 'NUMBER_OUT_OF_RANGE', 'which.places[0]'],
    ['places of a description', { op: 'PAUSE', which: { ref: 'MATCHING', places: [1] } }, 'FIELD_NOT_TAKEN', 'which.places'],
    ['a network FloFi has none of', { op: 'LIST', where: { networks: ['mars'] } }, 'VALUE_NOT_LISTED', 'where.networks[0]'], ['an address for a symbol', { op: 'LIST', where: { assets: ['0x' + '1'.repeat(40)] } }, 'ASSET_INVALID', 'where.assets[0]'],
    ['nothing to create', { op: 'CREATE' }, 'GUARDIANS_REQUIRED', 'guardians'], ['too many', { op: 'CREATE', guardians: Array.from({ length: 7 }, () => ({ type: 'LENDING' })) }, 'GUARDIANS_TOO_MANY', 'guardians'], ['no kind', create({ networks: ['base'] }), 'TYPE_REQUIRED', 'guardians[0].type'],
    ['a figure of another kind', create({ type: 'LIQUIDITY', conditions: [HF] }), 'METRIC_NOT_OF_TYPE', 'guardians[0].conditions[0].metric'],
    ['no side', create({ type: 'LENDING', conditions: [{ metric: 'LTV', threshold: '70' }] }), 'COMPARISON_REQUIRED', 'guardians[0].conditions[0].comparison'], ['no number', create({ type: 'LENDING', conditions: [{ metric: 'LTV', comparison: 'GT' }] }), 'THRESHOLD_REQUIRED', 'guardians[0].conditions[0].threshold'],
    ['a number for a state', create({ type: 'LIQUIDITY', conditions: [{ metric: 'IN_RANGE', comparison: 'LT', threshold: '5' }] }), 'THRESHOLD_NOT_TAKEN', 'guardians[0].conditions[0].threshold'],
    ['a number no figure reaches', create({ type: 'LENDING', conditions: [{ metric: 'LTV', comparison: 'GT', threshold: '70000' }] }), 'THRESHOLD_INVALID', 'guardians[0].conditions[0].threshold'],
    ['a number with its unit', create({ type: 'LENDING', conditions: [{ ...HF, threshold: '1,35' }] }), 'NUMBER_INVALID', 'guardians[0].conditions[0].threshold'],
    ['a quote of another number', create({ type: 'LENDING', conditions: [{ ...HF, threshold: '1.5', said: '1,35' }] }), 'NUMBER_MISMATCH', 'guardians[0].conditions[0].said'], ['one ten times it', create({ type: 'LENDING', conditions: [{ metric: 'LTV', comparison: 'GT', threshold: '70', said: '7%' }] }), 'NUMBER_MISMATCH', 'guardians[0].conditions[0].said'],
    ['a fall written as a rise', create({ type: 'LIQUIDITY', conditions: [{ metric: 'POOL_TVL_USD', comparison: 'LTE', threshold: '20', sinceFirstCheck: true }] }), 'CHANGE_SIGN', 'guardians[0].conditions[0].threshold'],
    ['a move of a level', create({ type: 'LENDING', conditions: [{ metric: 'LTV', comparison: 'GTE', threshold: '5', sinceFirstCheck: true }] }), 'CHANGE_NOT_MEASURED', 'guardians[0].conditions[0].sinceFirstCheck'],
    ['markets of a loan', create({ type: 'LENDING', conditions: [{ ...HF, otherNetworks: ['base'] }] }), 'MARKETS_NOT_TAKEN', 'guardians[0].conditions[0].otherNetworks'],
    ['two and no word between them', create({ type: 'LENDING', conditions: [HF, { metric: 'LTV', comparison: 'GT', threshold: '70' }] }), 'JOIN_REQUIRED', 'guardians[0].join'],
    ['five', create({ type: 'LENDING', join: 'ANY', conditions: Array.from({ length: 5 }, () => HF) }), 'CONDITIONS_TOO_MANY', 'guardians[0].conditions'],
    ['a time the checks cannot see', create({ type: 'LENDING', conditions: [HF], sustainedMinutes: 10, checkEveryMinutes: 60 }), 'SUSTAINED_INVALID', 'guardians[0].sustainedMinutes'], ['three minutes', create({ type: 'LENDING', sustainedMinutes: 3 }), 'NUMBER_OUT_OF_RANGE', 'guardians[0].sustainedMinutes'],
    ['claims where the rewards are in the deposit', create({ type: 'LENDING', protocols: ['Jupiter Lend'], conditions: [{ metric: 'CLAIMABLE_USD', comparison: 'GT', threshold: '20' }] }), 'NOT_READ_THERE', 'guardians[0].conditions[0].metric'],
    ['claims of a pool that states none', create({ type: 'LIQUIDITY', protocols: ['Uniswap V3'], conditions: [{ metric: 'CLAIMABLE_USD', comparison: 'GT', threshold: '20' }] }), 'NOT_READ_THERE', 'guardians[0].conditions[0].metric'],
    ['what a Raydium position earned since it was opened', create({ type: 'LIQUIDITY', protocols: ['Raydium CLMM'], conditions: [{ metric: 'FEES_EARNED_USD', comparison: 'GT', threshold: '20' }] }), 'NOT_READ_THERE', 'guardians[0].conditions[0].metric'],
    ['a loss on Raydium', create({ type: 'LIQUIDITY', protocols: ['Raydium CLMM'], conditions: [{ metric: 'IMPERMANENT_LOSS', comparison: 'GT', threshold: '5' }] }), 'NOT_READ_THERE', 'guardians[0].conditions[0].metric'],
    ['a step on Raydium', create({ type: 'LIQUIDITY', protocols: ['Raydium CLMM'], mode: 'PREPARE', prepare: { step: 'EXIT' } }), 'NOT_READ_THERE', 'guardians[0].prepare'],
    ['a health factor on Kamino', create({ type: 'LENDING', protocols: ['Kamino Lend'], conditions: [HF] }), 'HEALTH_FACTOR_ONLY_ON_AAVE', 'guardians[0].conditions[0].metric'],
    ['a loan in a pool', create({ type: 'LENDING', protocols: ['Uniswap V3'] }), 'PROTOCOL_NOT_OF_TYPE', 'guardians[0].protocols'], ['a coin in a protocol', create({ type: 'STABLECOIN', protocols: ['Aave V3'] }), 'PROTOCOL_NOT_OF_TYPE', 'guardians[0].protocols'],
    ['Aave on Solana', create({ type: 'LENDING', protocols: ['Aave V3'], networks: ['solana'] }), 'PROTOCOL_NOT_ON_NETWORK', 'guardians[0].networks'], ['Kamino on Base', create({ type: 'LENDING', protocols: ['Kamino Lend'], networks: ['base'] }), 'PROTOCOL_NOT_ON_NETWORK', 'guardians[0].networks'], ['Orca on Base, to prepare', { op: 'PREPARE', where: { protocols: ['Orca Whirlpools'], networks: ['base'] }, prepare: { step: 'REBALANCE' } }, 'PROTOCOL_NOT_ON_NETWORK', 'where.networks'],
    ['a health factor on Solana', create({ type: 'LENDING', networks: ['solana'], conditions: [HF] }), 'HEALTH_FACTOR_ONLY_ON_AAVE', 'guardians[0].conditions[0].metric'], ['one where Aave is not', create({ type: 'LENDING', networks: ['robinhood'], conditions: [HF] }), 'HEALTH_FACTOR_ONLY_ON_AAVE', 'guardians[0].conditions[0].metric'],
    ['a loan-to-value as a part of one', create({ type: 'LENDING', conditions: [{ metric: 'LTV', comparison: 'GT', threshold: '0.7' }] }), 'THRESHOLD_INVALID', 'guardians[0].conditions[0].threshold'], ['a repayment of nearly all of it', { op: 'PREPARE', prepare: { step: 'REPAY', untilMetric: 'LTV', until: '0.5' } }, 'THRESHOLD_INVALID', 'prepare.until'], ['a new one as a part', { op: 'EDIT', which: { ref: 'SHOWN' }, set: { threshold: { metric: 'LTV', value: '0.8' } } }, 'THRESHOLD_INVALID', 'set.threshold.value'],
    ['a repayment of a pool', { op: 'PREPARE', where: { types: ['LIQUIDITY'] }, prepare: { step: 'REPAY', untilMetric: 'HEALTH_FACTOR', until: '1.8' } }, 'STEP_NOT_OF_TYPE', 'prepare.step'], ['two kinds at once', { op: 'PREPARE', type: 'LENDING', where: { types: ['YIELD'] }, prepare: { step: 'WITHDRAW' } }, 'FIELD_INVALID', 'type'], ['a paused one, and which is not said', { op: 'PREPARE', where: { state: 'PAUSED' }, prepare: { step: 'WITHDRAW' } }, 'WHICH_REQUIRED', 'which'],
    ['an edit the checks cannot see', { op: 'EDIT', which: { ref: 'SHOWN' }, set: { sustainedMinutes: 10, checkEveryMinutes: 60 } }, 'SUSTAINED_INVALID', 'set.sustainedMinutes'],
    ['Bitcoin', create({ type: 'IDLE', networks: ['bitcoin'] }), 'NETWORK_NOT_WATCHED', 'guardians[0].networks'], ['two balances in one', create({ type: 'IDLE', assets: ['USDC', 'ETH'], conditions: [{ metric: 'AVAILABLE_BALANCE', comparison: 'GTE', threshold: '1' }] }), 'ONE_ASSET_REQUIRED', 'guardians[0].assets'],
    ['three assets of a pool', create({ type: 'LIQUIDITY', assets: ['A1', 'B1', 'C1'] }), 'ASSETS_TOO_MANY', 'guardians[0].assets'],
    ['a step and only alerts', create({ type: 'LENDING', mode: 'NOTIFY', prepare: { step: 'WITHDRAW' } }), 'MODE_CONFLICT', 'guardians[0].mode'], ['to prepare what', create({ type: 'LENDING', mode: 'PREPARE' }), 'STEP_REQUIRED', 'guardians[0].prepare'],
    ['a step of another kind', create({ type: 'LENDING', prepare: { step: 'REBALANCE' } }), 'STEP_NOT_OF_TYPE', 'guardians[0].prepare.step'], ['a coin beside a repayment', create({ type: 'LENDING', prepare: { step: 'REPAY', until: '2', untilMetric: 'HEALTH_FACTOR', coin: 'USDC' } }), 'FIELD_NOT_TAKEN', 'guardians[0].prepare.coin'],
    ['a goal the alert is still on at', create({ type: 'LENDING', conditions: [{ ...HF, threshold: '1.8' }], prepare: { step: 'REPAY', untilMetric: 'HEALTH_FACTOR', until: '1.3' } }), 'GOAL_INVALID', 'guardians[0].prepare.until'], ['the same of a loan-to-value', create({ type: 'LENDING', conditions: [{ metric: 'LTV', comparison: 'GT', threshold: '60' }], prepare: { step: 'ADD_COLLATERAL', untilMetric: 'LTV', until: '75' } }), 'GOAL_INVALID', 'guardians[0].prepare.until'],
    ['a goal that is the liquidation', create({ type: 'LENDING', prepare: { step: 'REPAY', until: '1', untilMetric: 'HEALTH_FACTOR' } }), 'GOAL_INVALID', 'guardians[0].prepare.until'], ['into no coin', create({ type: 'STABLECOIN', prepare: { step: 'CONVERT' } }), 'COIN_REQUIRED', 'guardians[0].prepare.coin'],
    ['10% of slippage', create({ type: 'LIQUIDITY', prepare: { step: 'REBALANCE', slippagePercent: '10' } }), 'SLIPPAGE_INVALID', 'guardians[0].prepare.slippagePercent'], ['a range of all', create({ type: 'LIQUIDITY', prepare: { step: 'REBALANCE', rangePercent: '95' } }), 'RANGE_INVALID', 'guardians[0].prepare.rangePercent'],
    ['a day that is none', create({ type: 'LENDING', during: { weekdays: [8] } }), 'NUMBER_OUT_OF_RANGE', 'guardians[0].during.weekdays[0]'], ['an hour that is none', create({ type: 'LENDING', during: { from: '9h' } }), 'WINDOW_INVALID', 'guardians[0].during.from'], ['always', create({ type: 'LENDING', during: { from: '00:00' } }), 'WINDOW_INVALID', 'guardians[0].during.weekdays'],
    ['a name with a hidden sign', create({ type: 'LENDING', name: 'a\u202eb' }), 'NAME_INVALID', 'guardians[0].name'],
    ['a new number without its unit', { op: 'EDIT', which: { ref: 'CARD' }, set: { threshold: { value: '15' } } }, 'UNIT_REQUIRED', 'set.threshold.unit'], ['one in the unit of another figure', { op: 'EDIT', which: { ref: 'CARD' }, set: { threshold: { metric: 'HEALTH_FACTOR', value: '15', unit: 'PERCENT' } } }, 'UNIT_NOT_OF_METRIC', 'set.threshold.unit'],
    ['one number and a whole condition', { op: 'EDIT', which: { ref: 'CARD' }, set: { threshold: { value: '15', unit: 'PERCENT' }, conditions: [HF] } }, 'CONDITION_TWICE', 'set.threshold'], ['a condition of two kinds', { op: 'EDIT', which: { ref: 'SHOWN' }, set: { join: 'ALL', conditions: [HF, { metric: 'IN_RANGE' }] } }, 'METRIC_NOT_OF_TYPE', 'set.conditions[1].metric'],
    ['what to prepare', { op: 'PREPARE' }, 'STEP_REQUIRED', 'prepare.step'], ['the new position with another width', { op: 'PREPARE', continueRebalance: true, prepare: { step: 'REBALANCE', rangePercent: '5' } }, 'FIELD_NOT_TAKEN', 'prepare'],
  ])('that is %s is refused with its own code, and never read as another one', (_, value, code, field) => { expect(no(value)).toEqual([code, field]); });
  it('"prepare the repayment", "prepara o pagamento", "prepara el pago": without a goal the model is told to ask for it, and with a Guardian that has one it is whole', () => {
    expect(no({ op: 'PREPARE', prepare: { step: 'REPAY' } })).toEqual(['GOAL_REQUIRED', 'prepare.until']);
    expect(no({ op: 'PREPARE', prepare: { step: 'REPAY', until: '1.8' } })).toEqual(['GOAL_REQUIRED', 'prepare.untilMetric']);
    expect(no({ op: 'PREPARE', where: { protocols: ['Kamino Lend'] }, prepare: { step: 'REPAY', until: '1.8', untilMetric: 'HEALTH_FACTOR' } })).toEqual(['HEALTH_FACTOR_ONLY_ON_AAVE', 'prepare.untilMetric']);
    expect(call({ op: 'PREPARE', which: { ref: 'SHOWN' }, prepare: { step: 'REPAY' } })).toEqual({ op: 'PREPARE', which: { ref: 'SHOWN' }, prepare: { step: 'REPAY' } });
    expect(call({ op: 'PREPARE', prepare: { step: 'REPAY', until: '1.8', untilMetric: 'HEALTH_FACTOR' } })).toEqual({ op: 'PREPARE', prepare: { step: 'REPAY', until: '1.8', untilMetric: 'HEALTH_FACTOR' } });
  });
  it('never throws, whatever is in it', () => {
    const odd: unknown[] = [undefined, 7, 'LIST', [], [{ op: 'LIST' }], { op: ['LIST'] }, { op: 'LIST', where: 'base' }, { op: 'CREATE', guardians: {} }, { op: 'CREATE', guardians: [null] }, { op: 'CREATE', guardians: ['LENDING'] }, { op: 'EDIT', which: 'SHOWN' }, { op: 'EDIT', which: { ref: 7 } }, { op: 'EDIT', which: { ref: 'SHOWN' }, set: { conditions: { a: 1 } } },
      { op: 'EDIT', which: { ref: 'SHOWN' }, set: { prepare: [] , threshold: [1] } }, { op: 'HISTORY', days: 1.5 }, { op: 'HISTORY', days: NaN }, create({ type: 'LENDING', conditions: [{ metric: '__proto__' }] }), create({ type: 'constructor' }), create({ type: 'LENDING', sustainedMinutes: '1e9' })];
    for (const value of odd) expect(readGuardianCall(value), JSON.stringify(value)).toMatchObject({ ok: false, code: expect.stringMatching(/^[A-Z_]+$/), field: expect.any(String) });
    expect(GUARDIAN_CALL_OPS).toHaveLength(11);
  });
  it('is the same when it is read again, as the page reads what the server read', () => {
    for (const value of [{ op: 'HISTORY', days: '7', where: { networks: ['BASE'] }, alertsOnly: true }, { op: 'PAUSE', which: { ref: 'all', except: { types: ['LENDING'], places: [2] } } }, { op: 'PREPARE', prepare: { step: 'REPAY', until: '1.80', untilMetric: 'HEALTH_FACTOR', said: '1,80' } }, { op: 'EDIT', which: { ref: 'SHOWN', all: true }, set: { threshold: { value: '15.0', metric: 'LTV', from: '10' }, telegram: false, name: ' Casa ' } },
      create({ type: 'YIELD', wallets: 'ALL', conditions: [{ metric: 'BETTER_APY', comparison: 'GTE', threshold: 2, otherNetworks: ['base'], minTvlUsd: '1000000' }], during: { weekdays: [7, 6] }, sustainedMinutes: 60, timesSaid: { sustainedMinutes: 'una hora' }, tellWhenOver: false })]) expect(call(call(value)), JSON.stringify(value)).toEqual(call(value));
  });
  it('a refusal is made of the call alone: it repeats no name, address or amount of the person', () => {
    for (const value of [create({ type: 'LENDING', name: 'x'.repeat(90) }), { op: 'LIST', where: { assets: ['0x' + 'a'.repeat(40)] } }, { op: 'LIST', wallet: '0x' + 'a'.repeat(40) }]) { const read = readGuardianCall(value); expect(read.ok ? '' : read.detail).not.toMatch(/xxxx|0xaaa/); }
  });
});

describe('a new Guardian, from its fields', () => {
  it('each figure of each kind is one a call can name, and becomes exactly the condition that is stored', () => {
    for (const type of GUARDIAN_TYPES) for (const metric of guardianMetrics(type)) {
      const condition = metric === 'IN_RANGE' ? { metric } : { metric, comparison: 'GT', threshold: '1.5' }, asset = metric === 'AVAILABLE_BALANCE' ? { assets: ['USDC'] } : {}, made = said(first(create({ type, ...asset, conditions: [condition] })));
      expect(made.missing).toEqual([]); expect(made.preset).toBe(false);
      expect(readGuardianExpression(made.expression, type), `${type} ${metric}`).toMatchObject({ ok: true, expression: { root: { op: 'IS', metric, value: metric === 'IN_RANGE' ? '1' : '1.5' } } });
      expect(guardianSettled(made)).not.toBeNull();
    }
    expect(new Set(GUARDIAN_TYPES.flatMap(guardianMetrics)).size).toBe(AUTHORED_METRICS.length);
  });
  it('each step of each kind is one it can prepare', () => {
    const more: Readonly<Record<string, object>> = { REPAY: { untilMetric: 'LTV', until: '50' }, ADD_COLLATERAL: { untilMetric: 'HEALTH_FACTOR', until: '2' }, CONVERT: { coin: 'USDC', slippagePercent: '0.5' }, SUPPLY: { keep: '100' }, REBALANCE: { rangePercent: '5', slippagePercent: '0.25' } };
    for (const type of GUARDIAN_TYPES) for (const step of GUARDIAN_RECIPES[type]) expect(said(first(create({ type, prepare: { step, ...more[step] } }))), `${type} ${step}`).toMatchObject({ mode: 'PREPARE', recipe: { kind: step }, assumed: ['CONDITION'] });
    expect(said(first(create({ type: 'LIQUIDITY', prepare: { step: 'REBALANCE', slippagePercent: '0.25' } }))).recipe).toEqual({ kind: 'REBALANCE', range: { kind: 'KEEP_WIDTH' }, slippageBps: 25 });
  });
  it('several conditions, a time, days and hours, a mode, a cooldown and an end are all kept', () => {
    const made = said(first(create({ type: 'LENDING', protocols: ['Aave V3'], networks: ['base', 'arbitrum-one'], conditions: [HF, { metric: 'LTV', comparison: 'GTE', threshold: '70' }], join: 'ANY', sustainedMinutes: 120, during: { weekdays: [5, 1, 2, 3, 4], from: '09:00', to: '18:00' }, checkEveryMinutes: 30, mode: 'MONITOR', cooldownMinutes: 1_440, tellWhenOver: false })));
    expect(made).toMatchObject({ type: 'LENDING', mode: 'MONITOR', cooldownMinutes: 1_440, recovery: false, scope: { protocols: ['Aave V3'], networks: ['arbitrum-one', 'base'], assets: [], wallets: null }, preset: false });
    expect(made.expression).toEqual({ version: 1, checkEveryMinutes: 30, root: { op: 'AND', id: 'a1', nodes: [{ op: 'SUSTAINED', id: 's1', minutes: 120, node: { op: 'OR', id: 'o1', nodes: [{ op: 'IS', id: 'c1', ...{ metric: 'HEALTH_FACTOR', comparison: 'LT', value: '1.35' } }, { op: 'IS', id: 'c2', metric: 'LTV', comparison: 'GTE', value: '70' }] } },
      { op: 'DURING', id: 'w1', weekdays: [1, 2, 3, 4, 5], from: '09:00', to: '18:00' }] } });
  });
  it('without a number it is FloFi\'s starting point, with the time they did give', () => {
    expect(said(first(create({ type: 'LENDING', protocols: ['Aave V3'] })))).toMatchObject({ preset: true, assumed: ['CONDITION', 'MODE'], expression: guardianPreset('LENDING', { aave: true }).expression });
    expect(said(first(create({ type: 'STABLECOIN', sustainedMinutes: 60 }))).expression!.root).toMatchObject({ op: 'SUSTAINED', minutes: 60, node: { metric: 'PEG_DEVIATION', value: '0.5' } });
    expect(said(first(create({ type: 'LENDING', checkEveryMinutes: 5 }))).expression).toMatchObject({ checkEveryMinutes: 5, root: { metric: 'LIQUIDATION_DISTANCE' } });
  });
});

describe('a change, from its fields', () => {
  const loan = { ...guardianPreset('LENDING', { aave: true }), type: 'LENDING' as const, mode: 'NOTIFY' as const, recipe: null }, set = (value: object): GuardianSet => { const read = call({ op: 'EDIT', which: { ref: 'SHOWN' }, set: value }); return read.op === 'EDIT' ? read.set! : {}; };
  const after = (value: object, current: Parameters<typeof guardianEdited>[0] = loan) => { const made = guardianChangeOf(set(value), current.type, [], current.expression); return made.ok ? guardianEdited(current, made.value) : made; };
  it('one number takes the place of the one it fits, and nothing else moves', () => {
    expect(after({ threshold: { value: '1.8', unit: 'RATIO' } })).toMatchObject({ ok: true, value: { mode: 'NOTIFY', cooldownMinutes: 360, expression: { checkEveryMinutes: 15, root: { metric: 'HEALTH_FACTOR', comparison: 'LT', value: '1.8' } } } });
    const idle = { ...guardianPreset('IDLE'), type: 'IDLE' as const, mode: 'NOTIFY' as const, recipe: null };
    expect(after({ threshold: { value: '1000', unit: 'USD' } }, idle)).toMatchObject({ value: { expression: { root: { minutes: 60, node: { nodes: [{ metric: 'AVAILABLE_USD', value: '1000' }, { metric: 'BEST_APY', value: '3' }] } } } } });
    // The number no comparison of it has is not put anywhere.
    expect(after({ threshold: { value: '15', unit: 'PERCENT' } })).toMatchObject({ ok: false, missing: [{ code: 'VALUE' }] });
    expect(after({ threshold: { metric: 'LIQUIDATION_DISTANCE', value: '15', unit: 'PERCENT' } })).toMatchObject({ value: { expression: { root: { metric: 'LIQUIDATION_DISTANCE', comparison: 'LT', value: '15' } } } });
  });
  it('a figure that nothing it watches states does not take the place of one that works', () => {
    const pool = (protocol: string) => ({ ...guardianPreset('LIQUIDITY'), type: 'LIQUIDITY' as const, mode: 'NOTIFY' as const, recipe: null, scope: { kind: 'WALLET', wallets: [], networks: [], protocols: [protocol], assets: [] } }) as unknown as Parameters<typeof guardianEditedBy>[0];
    const to = (metric: string, protocol: string) => { const next = guardianEditedBy(pool(protocol), set({ conditions: [{ metric, comparison: 'GT', threshold: '20' }] })); return next.ok ? 'OK' : next.missing[0]!.code; };
    expect([to('CLAIMABLE_USD', 'Uniswap V3'), to('FEES_EARNED_USD', 'Raydium CLMM'), to('IMPERMANENT_LOSS', 'Raydium CLMM')]).toEqual(['NOT_OFFERED', 'NOT_OFFERED', 'NOT_OFFERED']); expect([to('CLAIMABLE_USD', 'Raydium CLMM'), to('FEES_EARNED_USD', 'Orca Whirlpools'), to('FEES_USD', 'Uniswap V3')]).toEqual(['OK', 'OK', 'OK']);
  });
  it('the mode, the cooldown, the end, a time and what to prepare are each a change of their own', () => {
    expect(after({ mode: 'MONITOR' })).toMatchObject({ value: { mode: 'MONITOR', expression: loan.expression } }); expect(after({ cooldownMinutes: 1_440 })).toMatchObject({ value: { cooldownMinutes: 1_440, mode: 'NOTIFY' } }); expect(after({ tellWhenOver: false })).toMatchObject({ value: { recovery: false } });
    expect(after({ sustainedMinutes: 30 })).toMatchObject({ value: { expression: { checkEveryMinutes: 15, root: { op: 'SUSTAINED', minutes: 30, node: { value: '1.5' } } } } }); expect(after({ during: { weekdays: [6, 7] } })).toMatchObject({ value: { expression: { root: { op: 'AND', nodes: [{ value: '1.5' }, { op: 'DURING', weekdays: [6, 7], from: '00:00', to: '24:00' }] } } } });
    expect(after({ prepare: { step: 'REPAY', untilMetric: 'HEALTH_FACTOR', until: '1.8' } })).toMatchObject({ value: { mode: 'PREPARE', recipe: { kind: 'REPAY', target: { value: '1.8' } } } });
    expect(after({ prepare: { step: 'REBALANCE' } })).toMatchObject({ ok: false, code: 'STEP_NOT_OF_TYPE' }); expect(after({ mode: 'PREPARE' })).toMatchObject({ ok: false, missing: [{ code: 'RECIPE' }] });
  });
  it('hours alone keep the saved days, days alone keep the saved hours, and both are the whole of it', () => {
    const window = (id: string, weekdays: readonly number[], from: string, to: string) => ({ op: 'DURING' as const, id, weekdays, from, to }), weekend = { op: 'NOT' as const, id: 'n1', node: window('w1', [6, 7], '00:00', '24:00') };
    const beside = (...windows: readonly object[]) => ({ ...loan, expression: { version: 1, checkEveryMinutes: 15, root: { op: 'AND', id: 'a1', nodes: [loan.expression.root, ...windows] } } }) as unknown as typeof loan, nodes = (value: object, ...windows: readonly object[]) => { const made = after({ during: value }, beside(...windows)); return made.ok ? (made.value as unknown as { expression: { root: { nodes: unknown[] } } }).expression.root.nodes.slice(1) : made; };
    const week = window('w1', [1, 2, 3, 4, 5], '08:00', '20:00');
    expect(nodes({ from: '09:00', to: '18:00' }, week)).toMatchObject([{ op: 'DURING', weekdays: [1, 2, 3, 4, 5], from: '09:00', to: '18:00' }]); expect(nodes({ to: '18:00' }, week)).toMatchObject([{ weekdays: [1, 2, 3, 4, 5], from: '08:00', to: '18:00' }]); expect(nodes({ weekdays: [6] }, week)).toMatchObject([{ weekdays: [6], from: '08:00', to: '20:00' }]);
    expect(nodes({ weekdays: [6], from: '10:00', to: '12:00' }, week)).toMatchObject([{ weekdays: [6], from: '10:00', to: '12:00' }]);
    // Days that are left out stay out: the hours are one more part.
    expect(nodes({ from: '09:00', to: '18:00' }, weekend)).toMatchObject([{ op: 'NOT', node: { weekdays: [6, 7] } }, { op: 'DURING', weekdays: [1, 2, 3, 4, 5, 6, 7], from: '09:00', to: '18:00' }]);
    expect(nodes({ from: '09:00', to: '18:00' }, week, window('w2', [1], '10:00', '12:00'))).toMatchObject({ ok: false, missing: [{ code: 'TIMES' }] });
    expect(call(call({ op: 'EDIT', which: { ref: 'SHOWN' }, set: { during: { from: '9:00'.padStart(5, '0'), to: '18:00' } } }))).toEqual({ op: 'EDIT', which: { ref: 'SHOWN' }, set: { during: { from: '09:00', to: '18:00' } } });
  });
});

describe('the person\'s own numbers', () => {
  const unsaid = (words: readonly string[], ask: GuardianSet, language: 'EN' | 'PT' = 'PT') => guardianUnsaid(ask, words, language);
  const hf = (threshold: string, said?: string): GuardianSet => ({ conditions: [{ metric: 'HEALTH_FACTOR', comparison: 'LT', threshold, ...said ? { said } : {} }] });
  it.each<readonly [string, readonly string[], GuardianSet]>([
    ['written in an earlier message', ['cria um guardian pro emprestimo, limite 1.35, depois te falo onde', 'é o da aave na base'], hf('1.35')], ['with a comma', ['health factor de 1,125'], hf('1.125')], ['in words the reader knows', ['avisa quando chegar em um e meio'], hf('1.5')],
    ['in words of another language, quoted', ['quiero que me avises si mi LTV sube de setenta por ciento'], { conditions: [{ metric: 'LTV', comparison: 'GT', threshold: '70', said: 'setenta por ciento' }] }], ['quoted with other capitals and spaces', ['health factor de  Uno y   medio'], hf('1.5', 'uno y medio')],
    ['thousands in words', ['me avisa se passar de 50 mil'], { conditions: [{ metric: 'DEBT_USD', comparison: 'GT', threshold: '50000', said: '50 mil' }] }], ['as thousands with a letter', ['tell me above 10k'], { conditions: [{ metric: 'DEBT_USD', comparison: 'GT', threshold: '10000', said: '10k' }] }],
    ['a time in words', ['si baja de 1,4 durante media hora'], { ...hf('1.4'), sustainedMinutes: 30, timesSaid: { sustainedMinutes: 'media hora' } }], ['a time in hours', ['só se durar 2 horas'], { sustainedMinutes: 120 }], ['a fall', ['avisa se o tvl cair 20%'], { conditions: [{ metric: 'POOL_TVL_USD', comparison: 'LTE', threshold: '-20', sinceFirstCheck: true }] }],
    ['a name', ['chama ele de Meu Cofre'], { name: 'meu cofre' }], ['a loan-to-value as a part of one', ['LTV acima de 0,7'], { conditions: [{ metric: 'LTV', comparison: 'GT', threshold: '70', said: '0,7' }] }], ['a week', ['por 1 semana'], { sustainedMinutes: 10_080, timesSaid: { sustainedMinutes: '1 semana' } }], ['no time to last', ['na hora'], { sustainedMinutes: 0 }],
  ])('%s are theirs', (_, words, ask) => { expect(unsaid(words, ask)).toEqual([]); });
  it('one they never gave is told apart, and so is a quote of something they did not write or of another number', () => {
    expect(unsaid(['se liga no meu rolo da Aave'], hf('1.3'))).toEqual(['condition:0']); expect(unsaid(['me avisa antes'], hf('1.3', 'um ponto tres'))).toEqual(['condition:0']); expect(unsaid(['abaixo de 1,35 me chama'], hf('1.5', 'abaixo de 1,35'))).toEqual(['condition:0']);
    expect(unsaid(['avisa'], { sustainedMinutes: 30, checkEveryMinutes: 5, cooldownMinutes: 60, threshold: { value: '2', unit: 'RATIO' }, name: 'X1', prepare: { step: 'REPAY', until: '1.8', untilMetric: 'HEALTH_FACTOR' } })).toEqual(['threshold', 'sustainedMinutes', 'checkEveryMinutes', 'cooldownMinutes', 'until', 'name']);
    expect(quotes(['a'], '')).toBe(false); expect(quotes([], 'x')).toBe(false);
  });
  it('and is marked on its own field, as FloFi\'s starting points are', () => {
    const ask = first(create({ type: 'LENDING', conditions: [HF, { metric: 'LTV', comparison: 'GT', threshold: '70' }], join: 'ANY', sustainedMinutes: 30, prepare: { step: 'REPAY', until: '1.8', untilMetric: 'HEALTH_FACTOR' } })), made = said(ask);
    expect(guardianStarts(ask, { expression: made.expression!, recipe: made.recipe }, unsaid(['LTV de 70, por meia hora'], ask))).toEqual(['is:c1', 'every', 'cooldown', 'goal']);
    expect(guardianStarts({ threshold: { value: '2', unit: 'RATIO' } }, { expression: { ...made.expression!, root: { op: 'IS', id: 'c1', metric: 'HEALTH_FACTOR', comparison: 'LT', value: '2' } }, recipe: null }, ['threshold'], guardianPreset('LENDING', { aave: true }).expression)).toEqual(['is:c1']);
  });
});

describe('the builder a connected app uses too', () => {
  it('refuses a value that is not of the step by its name, instead of leaving it out', () => {
    expect(guardianRecipe('YIELD', { step: 'WITHDRAW', keep: '500' }, [])).toMatchObject({ ok: false, code: 'FIELD_NOT_TAKEN', field: 'prepare.keep', stored: 'GUARDIAN_RECIPE_INVALID' }); expect(guardianRecipe('LENDING', { step: 'REPAY', untilMetric: 'HEALTH_FACTOR', until: '1.8', rangePercent: '5' }, [])).toMatchObject({ code: 'FIELD_NOT_TAKEN', field: 'prepare.rangePercent' });
    expect(guardianRecipe('IDLE', { step: 'SUPPLY', keep: '500', said: '500' }, [])).toMatchObject({ ok: true, value: { kind: 'SUPPLY', keep: '500' } }); expect(guardianRecipe('YIELD', { step: 'WITHDRAW' }, [])).toMatchObject({ ok: true });
  });
  it('a starting point checked less often than it has to hold is refused for that reason', () => {
    for (const [type, checkEveryMinutes] of [['STABLECOIN', 30], ['IDLE', 240]] as const) expect(guardianCondition(type, { checkEveryMinutes }, guardianPreset(type).expression), type).toMatchObject({ ok: false, code: 'SUSTAINED_INVALID', stored: 'CONDITION_SUSTAINED_INVALID' });
    expect(guardianCondition('STABLECOIN', { checkEveryMinutes: 5 }, guardianPreset('STABLECOIN').expression)).toMatchObject({ ok: true, value: { checkEveryMinutes: 5 } });
  });
});
