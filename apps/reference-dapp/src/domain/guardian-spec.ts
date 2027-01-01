// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: what a model asks FloFi about the person's Guardians, in closed fields, and the one builder that turns such fields into the condition, the recipe and the settings every
 * Guardian is stored with. The chat, Telegram (`guardian-chat.ts`, `guardian-channel.ts`) and an app connected by MCP (`mcp/guardians.ts`) use it.
 *
 *   understood by the model   nothing here reads what the person asked. A field that is not one, or that its operation does not take, is refused with a code and never left out: a number that is dropped
 *                             in silence is an alert its owner believes they have
 *   checked by FloFi          every condition, recipe and time goes through the reader of every stored Guardian (`automations/guardian.ts`). A refusal is made of the call alone, so it may go back to
 *                             the model. What depends on the person's own Guardians is answered to the person (`guardian-chat.ts`)
 *   the person's numbers      each number is looked for in the person's own messages, or in the words of theirs the model quotes (`said`). One that is in neither is still used, and shown as a starting
 *                             point for its owner to check. One that only the model could read in their words ("setenta por ciento") is shown beside them (`guardianHeard`)
 *
 * Pure: no I/O, clock or wallet.
 */
import { AUTOMATION_AAVE_MARKETS } from './automation-markets.ts';
import { canonicalDecimal, compareDecimals } from '../automations/decimal.ts';
import { COMPARISONS, display, durationText, EXPRESSION_LIMITS, inUnit, leavesOf, networkName, nodesOf, say, type Comparison, type TimeWindow } from '../automations/expression.ts';
import { CLAIMS_OF, COLLECT_DESTINATIONS, scopeNames, comparesMarkets, GUARDIAN_LIMITS, GUARDIAN_METRICS, GUARDIAN_MODES, GUARDIAN_RECIPES, GUARDIAN_TARGET, GUARDIAN_TYPES, guardianChange, guardianMetrics, guardianMetricText, guardianMetricUnit, guardianPreset, readGuardianExpression, readGuardianRecipe, recipeReaches, POOLS_OF, WATCHED_TYPES,
  type GuardianExpression, type GuardianMetric, type GuardianMode, type GuardianRecipe, type GuardianScope, type GuardianType } from '../automations/guardian.ts';
import { validTime } from '../automations/schedule.ts';
import { MARKET_NETWORKS } from '../automations/trigger.ts';
import type { Language } from '../i18n/language.ts';
import { guardianEdited, type GuardianAmount, type GuardianAssumed, type GuardianQuestion, type GuardianSaid, type GuardianSettled } from './guardian-authoring.ts';
import { GUARDIAN_CARDS_MAX } from './guardian-card.ts';
import { convertInto } from './guardian-link.ts';
import { guardianWords, shiftedDecimal, wordsOfKind } from './guardian-words.ts';
import { networkIdentity } from './network-registry.ts';
import { PORTFOLIO_NETWORKS, PORTFOLIO_PROTOCOLS, type PortfolioNetwork, type PortfolioProtocol } from './portfolio-intent.ts';
import { DEFAULT_SLIPPAGE_BPS } from './slippage-policy.ts';

// ── The call ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
export const GUARDIAN_CALL_OPS = Object.freeze(['LIST', 'ATTENTION', 'STATUS', 'HISTORY', 'CREATE', 'EDIT', 'PAUSE', 'RESUME', 'DELETE', 'PREPARE', 'DISMISS'] as const);
export const GUARDIAN_REFS = Object.freeze(['SHOWN', 'CARD', 'PLACES', 'MATCHING', 'ALL'] as const);
export const GUARDIAN_UNITS = Object.freeze(['RATIO', 'PERCENT', 'POINTS', 'USD', 'ASSET'] as const);
export const GUARDIAN_STEPS: readonly GuardianRecipe['kind'][] = Object.freeze([...new Set(GUARDIAN_TYPES.flatMap(type => GUARDIAN_RECIPES[type]))]);
/** One comparison. IN_RANGE has neither `comparison` nor `threshold` and means that the price left the range. `said`: the person's exact words for the number. */
export type GuardianConditionAsk = { readonly metric: GuardianMetric; readonly comparison?: Comparison; readonly threshold?: string; readonly said?: string; readonly sinceFirstCheck?: true; readonly otherNetworks?: readonly string[]; readonly minTvlUsd?: string };
export type GuardianPrepareAsk = { readonly step: GuardianRecipe['kind']; readonly untilMetric?: 'HEALTH_FACTOR' | 'LTV'; readonly until?: string; readonly rangePercent?: string; readonly slippagePercent?: string; readonly coin?: 'USDC' | 'USDT';
  readonly keep?: string; readonly said?: string };
/** What they said of the days and the hours. Of a new Guardian the rest is every day, or all day; of a saved one it is what it has. */
export type GuardianDuring = { readonly weekdays?: readonly number[]; readonly from?: string; readonly to?: string };
const TIMES = ['sustainedMinutes', 'checkEveryMinutes', 'cooldownMinutes'] as const;
export type GuardianSettingsAsk = { readonly mode?: GuardianMode; readonly conditions?: readonly GuardianConditionAsk[]; readonly join?: 'ALL' | 'ANY'; /** 0: at once, without the time it would have to last. */ readonly sustainedMinutes?: number; readonly during?: GuardianDuring; readonly checkEveryMinutes?: number;
  readonly cooldownMinutes?: number; readonly tellWhenOver?: boolean; readonly telegram?: boolean; readonly name?: string; readonly prepare?: GuardianPrepareAsk; /** The person's exact words for each time. */ readonly timesSaid?: Readonly<Partial<Record<(typeof TIMES)[number], string>>> };
/** The number of a saved Guardian, or of a card: what it is about is not known to the model, so it says only what the person did. `unit` RATIO: a bare number. */
export type GuardianThresholdAsk = { readonly metric?: GuardianMetric; readonly comparison?: Comparison; readonly value: string; readonly unit: (typeof GUARDIAN_UNITS)[number]; readonly from?: string; readonly said?: string };
export type GuardianSet = GuardianSettingsAsk & { readonly threshold?: GuardianThresholdAsk };
export type GuardianWhereAsk = { readonly types?: readonly GuardianType[]; readonly networks?: readonly PortfolioNetwork[]; readonly protocols?: readonly PortfolioProtocol[]; /** Symbols in capitals; two for a pool. */ readonly assets?: readonly string[];
  readonly state?: 'ACTIVE' | 'PAUSED' };
/**
 * Which ones, as the person pointed at them. SHOWN: the one FloFi showed last, or all of those with `all`. CARD: the card on screen (`places`: which card, of several). PLACES: numbers of the list shown last.
 * MATCHING: the ones `where` describes. ALL: every one of those.
 */
export type GuardianWhich = { readonly ref: (typeof GUARDIAN_REFS)[number]; readonly places?: readonly number[]; readonly all?: true; readonly except?: GuardianWhereAsk & { readonly places?: readonly number[] } };
export type GuardianAsk = { readonly type: GuardianType; /** Every wallet of theirs. */ readonly wallets?: 'ALL' } & Omit<GuardianWhereAsk, 'types' | 'state'> & GuardianSettingsAsk;
type About = { readonly which?: GuardianWhich; readonly where?: GuardianWhereAsk };
export type GuardianCall = ({ readonly op: 'LIST' | 'ATTENTION' | 'STATUS' } & About) | ({ readonly op: 'HISTORY'; readonly days?: number; readonly alertsOnly?: true } & About)
  | { readonly op: 'CREATE'; readonly guardians: readonly GuardianAsk[] }
  | { readonly op: 'EDIT'; readonly which: GuardianWhich; readonly where?: GuardianWhereAsk; /** Absent: they only asked to edit it, and its card opens with what it has. */ readonly set?: GuardianSet }
  | { readonly op: 'PAUSE' | 'RESUME' | 'DELETE'; readonly which: GuardianWhich; readonly where?: GuardianWhereAsk }
  | ({ readonly op: 'PREPARE'; readonly type?: GuardianType; readonly prepare?: GuardianPrepareAsk; /** The second half of a rebalance whose exit was done. */ readonly continueRebalance?: true } & About)
  | { readonly op: 'DISMISS' };

/**
 * Why a call is not one. Each says what the model has to correct or to ask, and is made of the call alone: never of a Guardian, a position or a wallet of the person.
 */
export type GuardianCallCode = 'CALL_INVALID' | 'OP_INVALID' | 'FIELD_UNKNOWN' | 'FIELD_NOT_TAKEN' | 'FIELD_INVALID' | 'VALUE_NOT_LISTED' | 'NUMBER_INVALID' | 'NUMBER_OUT_OF_RANGE' | 'NUMBER_MISMATCH' | 'NAME_INVALID' | 'WINDOW_INVALID'
  | 'WHICH_REQUIRED' | 'PLACES_REQUIRED' | 'GUARDIANS_REQUIRED' | 'GUARDIANS_TOO_MANY' | 'TYPE_REQUIRED' | 'NETWORK_NOT_WATCHED' | 'PROTOCOL_NOT_OF_TYPE' | 'PROTOCOL_NOT_ON_NETWORK' | 'ASSET_INVALID' | 'ASSETS_TOO_MANY' | 'ONE_ASSET_REQUIRED'
  | 'CONDITIONS_REQUIRED' | 'CONDITIONS_TOO_MANY' | 'CONDITION_INVALID' | 'CONDITION_TWICE' | 'JOIN_REQUIRED' | 'METRIC_NOT_OF_TYPE' | 'COMPARISON_REQUIRED' | 'THRESHOLD_REQUIRED' | 'THRESHOLD_NOT_TAKEN' | 'THRESHOLD_INVALID' | 'UNIT_REQUIRED'
  | 'UNIT_NOT_OF_METRIC' | 'CHANGE_NOT_MEASURED' | 'CHANGE_SIGN' | 'MARKETS_NOT_TAKEN' | 'HEALTH_FACTOR_ONLY_ON_AAVE' | 'NOT_READ_THERE' | 'SUSTAINED_INVALID'
  | 'MODE_CONFLICT' | 'STEP_REQUIRED' | 'STEP_NOT_OF_TYPE' | 'GOAL_REQUIRED' | 'GOAL_INVALID' | 'COIN_REQUIRED' | 'COIN_NOT_THERE' | 'RANGE_INVALID' | 'SLIPPAGE_INVALID' | 'KEEP_INVALID';
/** `stored`: the code the reader of a stored Guardian gives for the same, which a connected app is answered with. */
export type GuardianRefusal = { readonly ok: false; readonly code: GuardianCallCode; readonly field: string; readonly detail: string; readonly stored: string };
export type GuardianMade<T> = { readonly ok: true; readonly value: T } | GuardianRefusal;
export type GuardianCallRead = { readonly ok: true; readonly call: GuardianCall } | { readonly ok: false; readonly code: GuardianCallCode; readonly field: string; readonly detail: string };
const refusal = (code: GuardianCallCode, field: string, detail: string, stored = 'GUARDIAN_INVALID'): GuardianRefusal => ({ ok: false, code, field, detail, stored });
const made = <T,>(value: T): GuardianMade<T> => ({ ok: true, value });

// ── The builder: closed fields as a Guardian stores them ─────────────────────────────────────────────────────────────────────────────────
/** The protocols each holds positions of a kind on. An asset of the wallet is watched wherever it is. */
export const PROTOCOL_TYPES: Readonly<Record<string, readonly GuardianType[]>> = { 'Aave V3': ['LENDING', 'YIELD'], 'Kamino Lend': ['LENDING', 'YIELD'], 'Jupiter Lend': ['LENDING', 'YIELD'], 'Uniswap V3': ['LIQUIDITY', 'REWARDS'], 'Orca Whirlpools': ['LIQUIDITY', 'REWARDS'], 'Meteora DLMM': ['LIQUIDITY', 'REWARDS'], 'Raydium CLMM': ['LIQUIDITY', 'REWARDS'] };
const AAVE_NETWORKS: readonly string[] = AUTOMATION_AAVE_MARKETS.flatMap(market => networkIdentity(market.chain)?.key ?? []);
/** Whether a protocol has positions on one of these networks. A Guardian of a place that is nowhere would never find anything, and its owner would wait for it. */
const isOn = (protocol: string, networks: readonly string[]): boolean => !networks.length || networks.some(network => protocol === 'Aave V3' ? AAVE_NETWORKS.includes(network) : (protocol === 'Uniswap V3') !== (network === 'solana'));
/** Whether none of the loans of a place can state a health factor. */
const withoutHealth = (protocols: readonly string[], networks: readonly string[]): boolean => protocols.length > 0 && !protocols.includes('Aave V3') || !isOn('Aave V3', networks);
const CONDITION = 'GUARDIAN_CONDITION_INVALID', RECIPE = 'GUARDIAN_RECIPE_INVALID';
const ofTypes = (metric: GuardianMetric): string => GUARDIAN_TYPES.filter(type => guardianMetrics(type).includes(metric)).join(' and ');
/** A condition in the grammar every Guardian is stored in, or the first thing that is no part of one. Without conditions it is `start`, checked as often as was asked. */
export function guardianCondition(type: GuardianType, { conditions, join, sustainedMinutes, checkEveryMinutes }: Pick<GuardianSettingsAsk, 'conditions' | 'join' | 'sustainedMinutes' | 'checkEveryMinutes'>, start: GuardianExpression, path = ''): GuardianMade<GuardianExpression> {
  const whole = (expression: unknown): GuardianMade<GuardianExpression> => { const read = readGuardianExpression(expression, type);
    return read.ok ? made(read.expression) : read.code === 'CONDITION_SUSTAINED_INVALID' ? refusal('SUSTAINED_INVALID', `${path}sustainedMinutes`, 'sustainedMinutes is at least checkEveryMinutes and at most 10080.', read.code)
      : read.code === 'CONDITION_TOO_COMPLEX' ? refusal('CONDITIONS_TOO_MANY', `${path}conditions`, `One Guardian compares at most ${GUARDIAN_LIMITS.predicates} figures.`, read.code) : refusal('CONDITION_INVALID', `${path}conditions`, 'This is no condition of a Guardian.', read.code); };
  if (!conditions) return join || sustainedMinutes !== undefined ? refusal('CONDITIONS_REQUIRED', `${path}conditions`, 'join and sustainedMinutes are of the conditions: send the conditions too, whole.', CONDITION)
    : whole({ ...start, checkEveryMinutes: checkEveryMinutes ?? start.checkEveryMinutes });
  if (conditions.length > 1 && !join) return refusal('JOIN_REQUIRED', `${path}join`, 'With two or more conditions, say in join whether ALL must hold or ANY one is enough. Ask the person.', CONDITION);
  const nodes: unknown[] = [];
  for (const [i, { metric, comparison, threshold, sinceFirstCheck, otherNetworks, minTvlUsd }] of conditions.entries()) {
    const at = `${path}conditions[${i}].`, range = metric === 'IN_RANGE', no = (code: GuardianCallCode, field: string, detail: string, stored = CONDITION) => refusal(code, at + field, detail, stored);
    if (!guardianMetrics(type).includes(metric)) return no('METRIC_NOT_OF_TYPE', 'metric', `${metric} is a figure of ${ofTypes(metric)}. A ${type} Guardian compares ${guardianMetrics(type).join(', ')}.`);
    if (range && (comparison !== undefined || threshold !== undefined)) return no('THRESHOLD_NOT_TAKEN', 'threshold', 'IN_RANGE takes no comparison and no threshold.');
    if (!range && comparison === undefined) return no('COMPARISON_REQUIRED', 'comparison', `${metric} needs a comparison and the person's threshold.`);
    if (!range && threshold === undefined) return no('THRESHOLD_REQUIRED', 'threshold', `${metric} needs a comparison and the person's threshold.`);
    if (!comparesMarkets(metric) && (otherNetworks || minTvlUsd)) return no('MARKETS_NOT_TAKEN', otherNetworks ? 'otherNetworks' : 'minTvlUsd', `${metric} is not compared with other markets.`);
    if (sinceFirstCheck && !guardianChange(metric)) return no('CHANGE_NOT_MEASURED', 'sinceFirstCheck', `FloFi compares ${metric} with a level only, and not with its first check.`);
    const node = { op: 'IS', id: `c${i + 1}`, metric, comparison: range ? 'LT' : comparison, value: range ? '1' : threshold, ...sinceFirstCheck ? { change: true } : {}, ...comparesMarkets(metric) ? { market: { networks: otherNetworks ?? [], minTvlUsd: minTvlUsd ?? null } } : {} };
    // Read by itself first, so that a refusal says which one it is.
    const alone = readGuardianExpression({ version: 1, root: node, checkEveryMinutes: 15 }, type);
    if (!alone.ok) return no(alone.code === 'CONDITION_THRESHOLD_INVALID' ? 'THRESHOLD_INVALID' : 'CONDITION_INVALID', 'threshold', `${metric} cannot be compared with ${threshold ?? 'that'}${minTvlUsd ? ` and a TVL of ${minTvlUsd}` : ''}.`, alone.code);
    nodes.push(node);
  }
  const all = nodes.length > 1 ? { op: join === 'ANY' ? 'OR' : 'AND', id: 'a1', nodes } : nodes[0], root = sustainedMinutes === undefined ? all : { op: 'SUSTAINED', id: 's1', minutes: sustainedMinutes, node: all };
  // A clock shorter than the type's usual interval is still seen at more than one check.
  return whole({ version: 1, root, checkEveryMinutes: checkEveryMinutes ?? (sustainedMinutes !== undefined && sustainedMinutes < 2 * start.checkEveryMinutes ? 5 : start.checkEveryMinutes) });
}
const REPAIRS: readonly GuardianRecipe['kind'][] = ['REPAY', 'ADD_COLLATERAL'];
/** Basis points exactly: a third decimal of a percent is not one. */
const bpsOf = (percent: string): number | null => { const [whole = '0', part = ''] = percent.split('.'), bps = part.length > 2 ? NaN : Number(whole) * 100 + Number(part.padEnd(2, '0')); return bps >= 1 && bps <= 300 ? bps : null; };
/** What to prepare, within the usual price difference unless the person named another. `networks`: where a coin is converted. */
export function guardianRecipe(type: GuardianType, ask: GuardianPrepareAsk, networks: readonly string[], path = ''): GuardianMade<GuardianRecipe> {
  const { step, untilMetric, until, rangePercent, slippagePercent, coin, keep } = ask, taken = OF_STEP[step] ?? [], extra = (Object.keys(ask) as (keyof GuardianPrepareAsk)[]).find(key => key !== 'step' && key !== 'said' && ask[key] !== undefined && !taken.includes(key));
  const told = `A ${type} Guardian prepares ${GUARDIAN_RECIPES[type].join(' or ')}. REPAY and ADD_COLLATERAL need untilMetric and until (a health factor above 1); CONVERT needs coin.`, no = (code: GuardianCallCode, field: string) => refusal(code, `${path}prepare.${field}`, told, RECIPE);
  if (!GUARDIAN_RECIPES[type].includes(step)) return no('STEP_NOT_OF_TYPE', 'step');
  if (extra) return refusal('FIELD_NOT_TAKEN', `${path}prepare.${extra}`, `${step} takes ${taken.join(', ') || 'nothing else'}: ${extra} would be lost.`, RECIPE);
  if (REPAIRS.includes(step) && (until === undefined || !untilMetric)) return no('GOAL_REQUIRED', until === undefined ? 'until' : 'untilMetric');
  if (step === 'CONVERT' && !coin) return no('COIN_REQUIRED', 'coin');
  const slippageBps = slippagePercent === undefined ? DEFAULT_SLIPPAGE_BPS : bpsOf(slippagePercent);
  if (slippageBps === null) return refusal('SLIPPAGE_INVALID', `${path}prepare.slippagePercent`, 'The price difference is from 0.01 to 3 percent.', RECIPE);
  const own: Readonly<Record<string, unknown>> = REPAIRS.includes(step) ? { target: { metric: untilMetric, value: until } } : step === 'REBALANCE' ? { range: rangePercent === undefined ? { kind: 'KEEP_WIDTH' } : { kind: 'PERCENT', percent: rangePercent }, slippageBps }
    : step === 'CONVERT' ? { to: convertInto(coin!, networks.length ? networks : undefined), slippageBps } : step === 'SUPPLY' ? { keep: keep ?? '0' } : step === 'COLLECT_BRIDGE' ? { to: COLLECT_DESTINATIONS[0] } : {};
  const read = readGuardianRecipe({ kind: step, ...own });
  return read ? made(read) : REPAIRS.includes(step) ? no('GOAL_INVALID', 'until') : step === 'REBALANCE' ? no('RANGE_INVALID', 'rangePercent') : step === 'CONVERT' ? no('COIN_NOT_THERE', 'coin') : no('KEEP_INVALID', 'keep');
}
/** The mode the fields say, or `start`. */
export function guardianMode({ mode, prepare }: Pick<GuardianSettingsAsk, 'mode' | 'prepare'>, start: GuardianMode, path = ''): GuardianMade<GuardianMode> {
  return prepare && mode && mode !== 'PREPARE' ? refusal('MODE_CONFLICT', `${path}mode`, 'prepare goes with mode PREPARE only.', RECIPE) : made(prepare ? 'PREPARE' : mode ?? start);
}
const NOBODY: GuardianSaid = { type: null, mode: null, scope: { all: false, wallets: null, protocols: [], networks: [], assets: [] }, expression: null, recipe: null, cooldownMinutes: null, recovery: null, change: null, missing: [], preset: false, assumed: [] };
const windowNode = (during: GuardianDuring | undefined): TimeWindow | null => during ? { op: 'DURING', id: 'w1', weekdays: [1, 2, 3, 4, 5, 6, 7], from: '00:00', to: '24:00', ...during } : null;
/** What FloFi filled in of a recipe, for its owner to see. */
const assumedIn = (prepare: GuardianPrepareAsk | undefined): readonly GuardianAssumed[] => !prepare ? [] : [...prepare.step === 'REBALANCE' && prepare.rangePercent === undefined ? ['RANGE' as const] : [], ...['REBALANCE', 'CONVERT'].includes(prepare.step) && prepare.slippagePercent === undefined ? ['SLIPPAGE' as const] : [],
  ...prepare.step === 'SUPPLY' && prepare.keep === undefined ? ['KEEP' as const] : []];
/** A time of 0 is no part of a condition. */
const lastingOf = ({ sustainedMinutes, ...ask }: GuardianSettingsAsk): GuardianSettingsAsk => sustainedMinutes ? { ...ask, sustainedMinutes } : ask;
const REFUSED_TIME = (path: string) => refusal('SUSTAINED_INVALID', `${path}sustainedMinutes`, 'sustainedMinutes is at least checkEveryMinutes and at most 10080.', 'CONDITION_SUSTAINED_INVALID');
/** Why a Guardian of this place could never find anything: a protocol without positions of its kind, or with none on these networks, or a health factor that no loan there states. Null: nothing says so. */
export function guardianNowhere({ type, protocols = [], networks = [], conditions, prepare }: Pick<GuardianAsk, 'type' | 'protocols' | 'networks' | 'conditions' | 'prepare'>, path = ''): GuardianRefusal | null {
  const at = (field: string) => path + field, strange = protocols.find(name => !PROTOCOL_TYPES[name]?.includes(type));
  if (strange) return refusal('PROTOCOL_NOT_OF_TYPE', at('protocols'), GUARDIAN_TARGET[type] === 'ASSET' ? `A ${type} Guardian watches assets wherever they are: leave protocols out.` : `A ${type} Guardian does not watch ${strange}.`);
  const elsewhere = protocols.find(name => !isOn(name, networks));
  if (elsewhere) return refusal('PROTOCOL_NOT_ON_NETWORK', at('networks'), `${elsewhere} has no positions on ${networks.map(networkName).join(' or ')}. Ask the person which one they mean.`);
  const onlyElsewhere = withoutHealth(protocols, networks), health = conditions?.findIndex(item => item.metric === 'HEALTH_FACTOR') ?? -1;
  if (onlyElsewhere && health >= 0) return refusal('HEALTH_FACTOR_ONLY_ON_AAVE', at(`conditions[${health}].metric`), 'Only Aave states a health factor. Elsewhere use LIQUIDATION_DISTANCE or LTV, and ask the person for that number.', CONDITION);
  const asks = (metric: GuardianMetric) => conditions?.findIndex(item => item.metric === metric) ?? -1, claims = asks('CLAIMABLE_USD'), loss = asks('IMPERMANENT_LOSS'), earned = asks('FEES_EARNED_USD'), readOnly = protocols.length > 0 && protocols.every(name => name === 'Raydium CLMM');
  const stated = CLAIMS_OF[type] ?? [], claimed = stated.some(name => (!protocols.length || (protocols as readonly string[]).includes(name)) && isOn(name, networks));
  // Of a kind that never compares it, the kind is what is wrong, and that is said next.
  if (claims >= 0 && !claimed && guardianMetrics(type).includes('CLAIMABLE_USD')) return refusal('NOT_READ_THERE', at(`conditions[${claims}].metric`), `FloFi reads the rewards to claim of ${stated.join(' and ') || 'loans and pools'} only. Tell the person, and offer another figure.`, CONDITION);
  if (readOnly && earned >= 0) return refusal('NOT_READ_THERE', at(`conditions[${earned}].metric`), 'FEES_EARNED_USD counts the fees FloFi collected, and it collects none on Raydium. Offer the fees to collect (FEES_USD).', CONDITION);
  if (readOnly && loss >= 0) return refusal('NOT_READ_THERE', at(`conditions[${loss}].metric`), 'Impermanent loss needs a position opened in FloFi, which opens none on Raydium. Tell the person, and offer another figure.', CONDITION);
  // Of Meteora no opening is kept, so nothing can be measured from it.
  const unkept = loss >= 0 ? loss : earned;
  if (unkept >= 0 && protocols.length && protocols.every(name => name === 'Meteora DLMM')) return refusal('NOT_READ_THERE', at(`conditions[${unkept}].metric`), 'FloFi keeps no opening record of Meteora positions, so it measures neither impermanent loss nor the fees earned in all. Offer the fees to collect (FEES_USD).', CONDITION);
  if (prepare && !readOnly && GUARDIAN_RECIPES[type].includes(prepare.step) && !recipeReaches(prepare.step, { kind: 'WALLET', networks, protocols, assets: [] })) return refusal('NOT_READ_THERE', at('prepare'), prepare.step === 'COLLECT_BRIDGE'
    ? 'COLLECT_BRIDGE is for the fees of Orca and Meteora positions on Solana. Elsewhere offer COLLECT.' : `FloFi prepares ${prepare.step} for ${POOLS_OF[prepare.step]!.join(' and ')} only. Offer COLLECT, EXIT or an alert.`, RECIPE);
  if (readOnly && prepare) return refusal('NOT_READ_THERE', at('prepare'), 'FloFi only reads Raydium positions: it prepares nothing for them. Offer an alert.', RECIPE);
  return onlyElsewhere && prepare?.untilMetric === 'HEALTH_FACTOR' ? refusal('HEALTH_FACTOR_ONLY_ON_AAVE', at('prepare.untilMetric'), 'Only Aave states a health factor. Elsewhere the goal is an LTV: ask the person for it.', RECIPE) : null;
}
/** A repayment that ends where the alert is still on is two numbers in each other's place. Null: it is not. */
export function guardianShort({ conditions, prepare }: Pick<GuardianAsk, 'conditions' | 'prepare'>, path = ''): GuardianRefusal | null {
  const short = prepare?.until !== undefined && conditions?.find(({ metric, comparison, threshold }) => metric === prepare.untilMetric && threshold !== undefined && compareDecimals(prepare.until!, threshold) === (metric === 'LTV' ? 1 : -1) && (comparison === 'LT' || comparison === 'LTE') === (metric !== 'LTV'));
  return short ? refusal('GOAL_INVALID', `${path}prepare.until`, `The goal ${prepare!.until} is on the wrong side of the alert at ${short.threshold}. Check which number is which, or ask.`, RECIPE) : null;
}
/** A new Guardian as a request that is whole (`guardian-authoring.ts`), so the same cards and links are made of it as of the person's own words. */
export function guardianSaidOf(ask: GuardianAsk, path = ''): GuardianMade<GuardianSaid> {
  const { type, protocols = [], networks = [], assets = [], during, prepare } = ask, start = guardianPreset(type, { aave: protocols.length === 1 && protocols[0] === 'Aave V3' }), at = (field: string) => path + field;
  const unwatched = networks.find(network => !(MARKET_NETWORKS as readonly string[]).includes(network)), pools = type === 'LIQUIDITY' || type === 'REWARDS', nowhere = guardianNowhere(ask, path), short = guardianShort(ask, path);
  if (unwatched) return refusal('NETWORK_NOT_WATCHED', at('networks'), `No Guardian watches ${unwatched}. It can watch ${MARKET_NETWORKS.join(', ')}.`);
  if (pools && assets.length > 2) return refusal('ASSETS_TOO_MANY', at('assets'), 'A pool has two assets: send one Guardian for each pool.');
  if (nowhere) return nowhere;
  if (ask.conditions?.some(item => item.metric === 'AVAILABLE_BALANCE') && assets.length !== 1) return refusal('ONE_ASSET_REQUIRED', at('assets'), 'AVAILABLE_BALANCE counts one asset: name exactly one, and send one Guardian for each.', CONDITION);
  const condition = ask.conditions ? guardianCondition(type, lastingOf(ask), start.expression, path) : ask.join ? guardianCondition(type, { join: ask.join }, start.expression, path) : made(start.expression);
  if (!condition.ok) return condition;
  const mode = guardianMode(ask, 'NOTIFY', path);
  if (!mode.ok) return mode;
  if (mode.value === 'PREPARE' && !prepare) return refusal('STEP_REQUIRED', at('prepare'), `Say in prepare what to prepare: ${GUARDIAN_RECIPES[type].join(' or ')}.`, RECIPE);
  const recipe = prepare ? guardianRecipe(type, prepare, networks, path) : null;
  if (recipe && !recipe.ok) return recipe;
  if (short) return short;
  // A time said without a number is of FloFi's own starting point, and days and hours are of all of it, exactly as in an edit.
  const minutes = ask.conditions ? null : ask.sustainedMinutes ?? null, every = ask.conditions ? null : ask.checkEveryMinutes ?? null, window = windowNode(during);
  const timed = minutes !== null || every !== null || window ? guardianEdited({ type, mode: 'NOTIFY', expression: condition.value, cooldownMinutes: start.cooldownMinutes, recovery: start.recovery, recipe: null },
    { ...NOBODY, change: { amount: null, from: null, comparison: null, minutes, checkEveryMinutes: every, window, metrics: [] } }, true) : null;
  if (timed && !timed.ok) return timed.missing[0]?.code === 'TOO_MANY' ? refusal('CONDITIONS_TOO_MANY', at('conditions'), 'This has more parts than one Guardian keeps.', 'CONDITION_TOO_COMPLEX') : REFUSED_TIME(path);
  const assumed: readonly GuardianAssumed[] = [...ask.conditions ? [] : ['CONDITION' as const], ...ask.mode || prepare ? [] : ['MODE' as const], ...assumedIn(prepare)];
  return made({ ...NOBODY, type, mode: mode.value, scope: { all: false, wallets: ask.wallets ?? null, protocols, networks: [...networks].sort(), assets }, expression: timed?.ok ? timed.value.expression : condition.value, recipe: recipe?.ok ? recipe.value : null,
    cooldownMinutes: ask.cooldownMinutes ?? null, recovery: ask.tellWhenOver ?? null, preset: !ask.conditions, assumed });
}
/** What an edit changes of a Guardian of this kind, as `guardianEdited` takes it, or why nothing of this kind can take it. `start`: the condition it has. */
export function guardianChangeOf(set: GuardianSet, type: GuardianType, networks: readonly string[], start: GuardianExpression, path = ''): GuardianMade<GuardianSaid> {
  const { threshold, during, prepare } = set, condition = set.conditions ? guardianCondition(type, lastingOf(set), start, path) : null;
  if (condition && !condition.ok) return condition;
  if (threshold?.metric && !guardianMetrics(type).includes(threshold.metric)) return refusal('METRIC_NOT_OF_TYPE', `${path}threshold.metric`, `${threshold.metric} is a figure of ${ofTypes(threshold.metric)}.`, CONDITION);
  const mode = guardianMode(set, 'NOTIFY', path), recipe = prepare ? guardianRecipe(type, prepare, networks, path) : null;
  if (!mode.ok) return mode;
  if (recipe && !recipe.ok) return recipe;
  const amount = (value: string): GuardianAmount => ({ value, readings: [value], unit: threshold!.unit === 'RATIO' ? null : threshold!.unit, symbol: null }), minutes = condition && set.sustainedMinutes ? null : set.sustainedMinutes ?? null, every = condition ? null : set.checkEveryMinutes ?? null, window = windowNode(during);
  return made({ ...NOBODY, mode: set.mode || prepare ? mode.value : null, expression: condition?.ok ? condition.value : null, recipe: recipe?.ok ? recipe.value : null, cooldownMinutes: set.cooldownMinutes ?? null, recovery: set.tellWhenOver ?? null, assumed: assumedIn(prepare),
    change: threshold || minutes !== null || every !== null || window ? { amount: threshold ? amount(threshold.value) : null, from: threshold?.from === undefined ? null : amount(threshold.from), comparison: threshold?.comparison ?? null, minutes, checkEveryMinutes: every, window, ...during ? { during } : {},
      metrics: threshold?.metric ? [threshold.metric] : [] } : null });
}
/** The values of a step the call names, over the ones it has already: a value that is not named is never put back to the usual one. Null: nothing of it changes. */
export function recipeOver(prepare: GuardianPrepareAsk | undefined, recipe: GuardianRecipe | null, own: GuardianRecipe | null): GuardianRecipe | null {
  if (!prepare || !recipe || own?.kind !== recipe.kind) return recipe;
  const next = { ...own, ...prepare.until !== undefined && 'target' in recipe ? { target: recipe.target } : {}, ...prepare.rangePercent !== undefined && 'range' in recipe ? { range: recipe.range } : {}, ...prepare.slippagePercent !== undefined && 'slippageBps' in recipe ? { slippageBps: recipe.slippageBps } : {},
    ...prepare.coin !== undefined && recipe.kind === 'CONVERT' && own.kind === 'CONVERT' ? { to: Object.fromEntries(Object.entries(recipe.to).filter(([network]) => network in own.to)) } : {}, ...prepare.keep !== undefined && 'keep' in recipe ? { keep: recipe.keep } : {} } as GuardianRecipe;
  return JSON.stringify(next) === JSON.stringify(own) ? null : next;
}
/** What a Guardian leaves open of a call's edit, when FloFi's questions about words do not say it: a figure it has no number of, whose number never takes the place of another, and a check that comes too late. */
export function guardianLacks({ code, metric, metrics }: GuardianQuestion, { checkEveryMinutes: every }: GuardianSet, language: Language): string | null {
  const figure = metric && guardianMetricText(metric, language), time = every && durationText(every, language);
  return code === 'TIME' && metric === 'ALLOCATION_DRIFT' ? say(language, 'This Guardian looks on the days of its schedule, not at an interval. Ask to monitor the allocation on other days.', 'Este Guardian verifica nos dias da agenda dele, não em um intervalo. Peça para monitorar a alocação em outros dias.')
    : code === 'VALUE' && figure && metrics?.length === 0 ? say(language, `This Guardian has no number for ${figure}. Say the whole new condition.`, `Este Guardian não tem número para ${figure}. Diga a nova condição inteira.`)
    : code === 'TIME' && time ? say(language, `It cannot be checked every ${time}: its condition waits for less than that. Say both times.`, `Não dá para verificar a cada ${time}: a condição espera menos que isso. Diga os dois tempos.`) : null;
}
/** A Guardian as it is after the edit of a call, or what this Guardian leaves open of it. The card of the chat, a card on screen and the link of Telegram are all made of this. */
export function guardianEditedBy(current: GuardianSettled & { readonly scope: GuardianScope }, set: GuardianSet): ReturnType<typeof guardianEdited> {
  const { type, scope, expression, recipe } = current, { networks, protocols } = scopeNames(scope), said = guardianChangeOf(set, type, networks, expression);
  const open = (code: GuardianQuestion['code']) => ({ ok: false as const, missing: [{ code, at: 0, end: 0 }] }), health = (of: GuardianExpression) => leavesOf(of.root).some(leaf => leaf.metric === 'HEALTH_FACTOR');
  if (!said.ok) return open(said.code === 'METRIC_NOT_OF_TYPE' ? 'ONE_KIND' : said.code === 'COIN_NOT_THERE' ? 'CONVERT_TO' : 'RECIPE');
  const next = guardianEdited(current, { ...said.value, recipe: said.value.recipe && (recipeOver(set.prepare, said.value.recipe, recipe) ?? recipe) }, true);
  if (next.ok && health(next.value.expression) && !health(expression) && withoutHealth(protocols, networks)) return open('NOT_STATED');
  // A figure that nothing it watches states would take the place of one that works, and never be read.
  const nowhere = (of: GuardianExpression) => guardianNowhere({ type, protocols: protocols as readonly PortfolioProtocol[], networks: networks as readonly PortfolioNetwork[], conditions: leavesOf(of.root).map(({ metric }) => ({ metric })) }) !== null;
  return next.ok && nowhere(next.value.expression) && !nowhere(expression) ? open('NOT_OFFERED') : next;
}
const PARTS: readonly (readonly (keyof GuardianSet)[])[] = [['threshold'], ['conditions', 'join'], ['sustainedMinutes', 'checkEveryMinutes'], ['during'], ['mode', 'prepare'], ['cooldownMinutes'], ['tellWhenOver']];
/** The parts of an edit that this Guardian can take, when it leaves one of them open: what is open is asked, and the rest is not lost with it. `taken`: what of the call that is. */
export function guardianEditedPartly<T extends Parameters<typeof guardianEditedBy>[0]>(current: T, set: GuardianSet): { readonly settings: T; readonly taken: GuardianSet } {
  let settings = current, taken: GuardianSet = {};
  for (const keys of PARTS) {
    const part = Object.fromEntries(keys.flatMap(key => set[key] === undefined ? [] : [[key, set[key]]])) as GuardianSet, next = Object.keys(part).length ? guardianEditedBy(settings, part) : null;
    if (next?.ok) { settings = { ...settings, ...next.value }; taken = { ...taken, ...part }; }
  }
  return { settings, taken };
}

// ── The person's own numbers ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
const bare = (value: string): string => value.replace(/^0+(?=\d)/, '').replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
/** The numbers a text writes in digits, each in every reading of its separators. */
export const digitsIn = (text: string): readonly string[] => (text.match(/\d+(?:[.,]\d+)*/g) ?? []).flatMap(number => [number.replace(/,/g, ''), number.replace(/\./g, '').replace(',', '.'), number.replace(',', '.')]);
/** Whether the person wrote this number, in any reading of its separators and in words too. */
function wroteNumber(text: string, value: string, language: Language): boolean {
  const said = [...wordsOfKind(guardianWords(text, language).words, 'NUM').flatMap(word => word.n.value ? [word.n.value, ...word.n.readings] : word.n.readings), ...digitsIn(text)];
  return said.some(number => bare(number) === bare(value));
}
/** Whether they wrote this time: in minutes, or in the hours or days it is. */
const wroteTime = (text: string, minutes: number, language: Language): boolean => wordsOfKind(guardianWords(text, language).words, 'TIME', 'HOLD', 'EVERY', 'SPAN').some(word => word.minutes === minutes)
  || [1, 60, 1_440].some(unit => minutes % unit === 0 && wroteNumber(text, String(minutes / unit), language));
/** One spelling of a text, to find a quote in it: capitals and spaces are not what a person said. */
const flat = (text: string): string => text.normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim();
/** Whether these are the person's own words, exactly. */
export const quotes = (words: readonly string[], said: string | undefined): boolean => { const quote = said === undefined ? '' : flat(said); return (quote.length > 1 || /\d/.test(quote)) && words.some(text => flat(text).includes(quote)); };
const unsigned = (value: string): string => value.replace(/^-/, '');
/** The numbers FloFi itself reads in a text, in words too, and whether that is all it can say: it knows every word, and none is a part of something ("a fifth"). */
const numbersIn = (text: string) => { const { words, odd } = guardianWords(text, 'EN'); return { whole: !odd && !wordsOfKind(words, 'ORD').length, numbers: [...wordsOfKind(words, 'NUM').flatMap(({ n }) => n.value ? [n.value, ...n.readings] : n.readings), ...digitsIn(text)].map(bare) }; };
/** The person's own way to write a number of a call: a loan-to-value of "0.7" is 70%. */
const forms = (value: string, metric?: GuardianMetric): readonly string[] => { const number = bare(unsigned(value)), share = metric === 'LTV' ? shiftedDecimal(number, -2) : null; return share === null ? [number] : [number, bare(share)]; };
/**
 * Whether a quote can be of this number: it writes it, or it has words FloFi does not know, which may be the number itself ("setenta por ciento") or its thousands and millions ("50 millones"). Words FloFi
 * reads whole, with another number or with none ("50 USDC", "my loan"), prove nothing.
 */
function holds(said: string, value: string, metric?: GuardianMetric): boolean {
  const { whole: known, numbers } = numbersIn(said), wanted = forms(value, metric), digits = digitsIn(said);
  return numbers.some(number => wanted.includes(number)) || !known && (!digits.length || digits.some(item => canonicalDecimal(bare(item)) !== null && [3, 6, 9].some(places => shiftedDecimal(bare(item), places) === wanted[0])));
}
/** The same for a share of an allocation, which is also said as a part of one: "half BTC" reads as 0.5, like a loan-to-value of "0.7". */
export const quotesShare = (words: readonly string[], said: string | undefined, percent: string): boolean => quotes(words, said) && holds(said!, percent, 'LTV');
/** Whether they wrote a number themselves, in digits or in the words FloFi reads. */
export const wroteIt = (words: readonly string[], value: string): boolean => words.some(text => numbersIn(text).numbers.includes(bare(value)));
const UNIT_MINUTES = [1, 60, 1_440, 10_080, 43_200] as const, TIME_WORDS = ['TIME', 'HOLD', 'EVERY', 'SPAN', 'COOL'] as const;
/** The same of a time: in minutes, hours, days, weeks or months of 30 days. */
function holdsTime(said: string, minutes: number): boolean {
  const { words, odd } = guardianWords(said, 'EN'), digits = digitsIn(said);
  return wordsOfKind(words, ...TIME_WORDS).some(word => word.minutes === minutes) || (digits.length ? digits.some(item => UNIT_MINUTES.some(unit => minutes % unit === 0 && bare(item) === String(minutes / unit))) : odd !== false);
}
/** How each number of a call is theirs. WROTE: FloFi reads it in their messages. QUOTED: only the model read it there, in the words it quotes. */
type Theirs = 'WROTE' | 'QUOTED' | null;
const numberOf = (value: string, said: string | undefined, words: readonly string[], language: Language, metric?: GuardianMetric): Theirs => words.some(text => forms(value, metric).some(number => wroteNumber(text, number, language))) ? 'WROTE' : quotes(words, said) && holds(said!, value, metric) ? 'QUOTED' : null;
const timeOf = (minutes: number, said: string | undefined, words: readonly string[], language: Language): Theirs => words.some(text => wroteTime(text, minutes, language) || wordsOfKind(guardianWords(text, language).words, 'COOL').some(word => word.minutes === minutes)) ? 'WROTE' : quotes(words, said) && holdsTime(said!, minutes) ? 'QUOTED' : null;
type Numbered = { readonly name: string; readonly theirs: Theirs; readonly said: string | undefined; readonly text: (language: Language) => string };
/** Every number of a call by the name `guardianStarts` knows, with whose it is. */
function numbered(ask: GuardianSet, words: readonly string[], language: Language): readonly Numbered[] {
  const { prepare, threshold } = ask, unitText = (value: string, unit: Parameters<typeof inUnit>[0]) => (shown: Language) => inUnit(unit, value, '', shown), one = (name: string, value: string | undefined, said: string | undefined, unit: Parameters<typeof inUnit>[0], metric?: GuardianMetric): readonly Numbered[] =>
    value === undefined ? [] : [{ name, said, theirs: numberOf(value, said, words, language, metric), text: unitText(unsigned(value), unit) }];
  return [...(ask.conditions ?? []).flatMap(({ metric, threshold: value, said, minTvlUsd, sinceFirstCheck }, i) => [...one(`condition:${i}`, value, said, (sinceFirstCheck ? guardianChange(metric) : null) ?? guardianMetricUnit(metric), metric),
    // The quote is of the threshold: of the size of a market it says something only when it writes a number.
    ...one('tvl', minTvlUsd, said && /\d/.test(said) ? said : undefined, 'USD')]), ...one('threshold', threshold?.value, threshold?.said, threshold?.unit ?? 'RATIO', threshold?.metric),
  ...TIMES.flatMap((key): readonly Numbered[] => { const minutes = ask[key]; return minutes === undefined || key === 'sustainedMinutes' && minutes === 0 ? [] : [{ name: key, said: ask.timesSaid?.[key], theirs: timeOf(minutes, ask.timesSaid?.[key], words, language), text: shown => durationText(minutes, shown) }]; }),
  ...one('until', prepare?.until, prepare?.said, prepare?.untilMetric === 'LTV' ? 'PERCENT' : 'RATIO', prepare?.untilMetric), ...one('rangePercent', prepare?.rangePercent, prepare?.said, 'PERCENT'), ...one('keep', prepare?.keep, prepare?.said, 'ASSET'), ...one('slippagePercent', prepare?.slippagePercent, prepare?.said, 'PERCENT')];
}
/** The numbers of a call that are neither in the person's messages nor in a quote of them, by the names `guardianStarts` knows. `name`: a name they did not say. */
export const guardianUnsaid = (ask: GuardianSet, words: readonly string[], language: Language): readonly string[] => [...numbered(ask, words, language).filter(({ theirs }) => theirs === null).map(({ name }) => name), ...ask.name === undefined || quotes(words, ask.name) ? [] : ['name']];
/** What only the model read in the person's words, beside those words, for them to see: “setenta por ciento” → 70%. */
export const guardianHeard = (ask: GuardianSet, words: readonly string[], language: Language): readonly { readonly name: string; readonly text: string }[] =>
  numbered(ask, words, language).flatMap(({ name, theirs, said = '', text }) => { const quote = said.replace(/\s+/g, ' ').trim(); return theirs === 'QUOTED' ? [{ name, text: `“${display(quote, 80) ? quote : '…'}” → ${text(language)}` }] : []; });
/**
 * The values of a card that are for its owner to check, by the id of their field (`guardianFields`): the ones FloFi filled in and the ones the model sent that the person never said. `before`: the condition
 * an edit started from. Of an edit, only what it changed is looked at. `own`: what it prepared before, whose values stay when the call names no other.
 */
export function guardianStarts(ask: GuardianSet, { expression, recipe }: Pick<GuardianSettled, 'expression' | 'recipe'>, unsaid: readonly string[], before: GuardianExpression | null = null, own: GuardianRecipe | null = null): readonly string[] {
  const fresh = before === null, open = (key: string, given: unknown) => given === undefined ? fresh : unsaid.includes(key), leaves = leavesOf(expression.root).filter(leaf => guardianMetricUnit(leaf.metric) !== 'STATE');
  const known = new Set((before ? leavesOf(before.root) : []).map(({ metric, comparison, value }) => `${metric} ${comparison} ${value}`)), moved = leaves.filter(({ metric, comparison, value }) => !known.has(`${metric} ${comparison} ${value}`));
  const invented = (ask.conditions ?? []).filter((_, i) => unsaid.includes(`condition:${i}`)), marked = ask.conditions ? leaves.filter(leaf => invented.some(item => item.metric === leaf.metric && item.threshold === leaf.value)) : ask.threshold ? unsaid.includes('threshold') ? moved : [] : fresh ? leaves : [];
  const { prepare } = ask, part = (id: string, key: 'until' | 'rangePercent' | 'slippagePercent' | 'keep') => prepare && (prepare[key] === undefined ? own?.kind !== recipe?.kind : unsaid.includes(key)) ? [id] : [];
  return [...marked.map(leaf => `is:${leaf.id}`), ...nodesOf(expression.root).flatMap(node => node.op === 'SUSTAINED' && open('sustainedMinutes', ask.sustainedMinutes) ? [`for:${node.id}`] : []), ...open('checkEveryMinutes', ask.checkEveryMinutes) ? ['every'] : [],
    ...open('cooldownMinutes', ask.cooldownMinutes) ? ['cooldown'] : [], ...unsaid.includes('tvl') ? ['tvl'] : [], ...recipe?.kind === 'REPAY' || recipe?.kind === 'ADD_COLLATERAL' ? part('goal', 'until') : recipe?.kind === 'REBALANCE' ? [...part('width', 'rangePercent'), ...part('slippage', 'slippagePercent')]
      : recipe?.kind === 'CONVERT' ? part('slippage', 'slippagePercent') : recipe?.kind === 'SUPPLY' ? part('keep', 'keep') : []];
}

// ── Reading a call ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
class Refused extends Error { readonly refusal: GuardianRefusal; constructor(refused: GuardianRefusal) { super(refused.code); this.refusal = refused; } }
const refuse = (code: GuardianCallCode, field: string, detail: string): never => { throw new Refused(refusal(code, field, detail)); };
const must = <T,>(read: GuardianMade<T>): T => { if (read.ok) return read.value; throw new Refused(read); };
type Raw = Readonly<Record<string, unknown>>;
/** A field a model fills in with nothing is one it left out. */
const empty = (value: unknown): boolean => value === undefined || value === null || value === '' || Array.isArray(value) && !value.length || typeof value === 'object' && !Array.isArray(value) && !Object.keys(value).length;
/** The fields of an object that say something. One that is no field of it is refused by its name: its value would be lost otherwise. */
function fieldsOf(value: unknown, path: string, allowed: readonly string[], known: readonly string[] = []): Raw {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return refuse('FIELD_INVALID', path.replace(/\.$/, '') || 'arguments', 'Expected an object.');
  const said = Object.entries(value as Raw).filter(([, item]) => !empty(item)), other = said.find(([key]) => !allowed.includes(key));
  if (other) return refuse(known.includes(other[0]) ? 'FIELD_NOT_TAKEN' : 'FIELD_UNKNOWN', `${path}${other[0].slice(0, 40)}`, `It takes ${allowed.join(', ') || 'nothing else'}.`);
  return Object.fromEntries(said);
}
/** A value of a closed list, in whatever capitals it was written. */
const among = <T extends string>(list: readonly T[], value: unknown, field: string): T => (typeof value === 'string' ? list.find(item => item.toLowerCase() === value.trim().toLowerCase()) : undefined) ?? refuse('VALUE_NOT_LISTED', field, `One of ${list.join(', ')}.`);
const manyOf = <T extends string>(list: readonly T[], value: unknown, field: string): readonly T[] => Array.isArray(value) ? [...new Set(value.map((item, i) => among(list, item, `${field}[${i}]`)))] : [among(list, value, field)];
/** A number as a plain decimal. A model sometimes sends it as a number, which is the same one. */
const decimalOf = (value: unknown, field: string, signed = false): string => {
  const text = canonicalDecimal(typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : null);
  return text === null || !signed && text.startsWith('-') ? refuse('NUMBER_INVALID', field, `A plain${signed ? '' : ' positive'} decimal with a point and no unit, such as 1.35.`) : text;
};
const wholeOf = (value: unknown, field: string, min: number, max: number): number => { const number = typeof value === 'string' && /^\d{1,6}$/.test(value) ? Number(value) : value;
  return !Number.isInteger(number) ? refuse('NUMBER_INVALID', field, `A whole number from ${min} to ${max}.`) : (number as number) < min || (number as number) > max ? refuse('NUMBER_OUT_OF_RANGE', field, `From ${min} to ${max}.`) : number as number; };
/** A loan-to-value of 0.7 is 0.7%, which nobody means: an alert that is always on, or a loan repaid almost whole. */
const percentOf = <T extends string | undefined>(metric: GuardianMetric | undefined, value: T, field: string): T => metric === 'LTV' && value !== undefined && compareDecimals(value, '1') === -1 && compareDecimals(value, '0') === 1 ? refuse('THRESHOLD_INVALID', field, 'LTV is in percent: for 0.7 or 70%, send 70.') : value;
const flagOf = (value: unknown, field: string): boolean => typeof value === 'boolean' ? value : refuse('FIELD_INVALID', field, 'true or false.');
const textOf = (value: unknown, field: string): string => typeof value === 'string' && value.length <= 200 ? value : refuse('FIELD_INVALID', field, 'The exact words of the person, short.');
/** A quote that is a bare number and not the number that was sent: one of the two is wrong, and only the model can say which. */
const quoted = (said: unknown, value: string | undefined, field: string, metric?: GuardianMetric): string => { const quote = textOf(said, field); return value !== undefined && digitsIn(quote).length && !holds(quote, value, metric) && !/\p{L}/u.test(quote) ? refuse('NUMBER_MISMATCH', field, `The words quoted are not ${value}. Send the number they say.`) : quote; };
const listed = (value: unknown, field: string, max: number): readonly unknown[] => !Array.isArray(value) ? refuse('FIELD_INVALID', field, 'Expected a list.') : value.length > max ? refuse('NUMBER_OUT_OF_RANGE', field, `At most ${max}.`) : value;
const SYMBOL = /^[A-Za-z0-9][A-Za-z0-9.₮]{0,14}$/;
const symbolsOf = (value: unknown, field: string): readonly string[] => [...new Set(listed(value, field, 5).map((item, i) => typeof item === 'string' && SYMBOL.test(item.trim()) ? item.trim().toUpperCase() : refuse('ASSET_INVALID', `${field}[${i}]`, 'One symbol, such as USDC. Never an address; a pool is two symbols.')))];
const placesIn = (value: unknown, field: string): readonly number[] => [...new Set(listed(value, field, 50).map((item, i) => wholeOf(item, `${field}[${i}]`, 1, 50)))];
const WHERE = ['types', 'networks', 'protocols', 'assets', 'state'] as const;
function whereOf(value: unknown, path: string): GuardianWhereAsk {
  const raw = fieldsOf(value, path, WHERE);
  return { ...raw.types ? { types: manyOf(WATCHED_TYPES, raw.types, `${path}types`) } : {}, ...raw.networks ? { networks: manyOf(PORTFOLIO_NETWORKS, raw.networks, `${path}networks`) } : {}, ...raw.protocols ? { protocols: manyOf(PORTFOLIO_PROTOCOLS, raw.protocols, `${path}protocols`) } : {},
    ...raw.assets ? { assets: symbolsOf(raw.assets, `${path}assets`) } : {}, ...raw.state ? { state: among(['ACTIVE', 'PAUSED'] as const, raw.state, `${path}state`) } : {} };
}
function whichOf(value: unknown): GuardianWhich {
  const raw = fieldsOf(value, 'which.', ['ref', 'places', 'all', 'except']);
  if (raw.ref === undefined) return refuse('WHICH_REQUIRED', 'which.ref', `Say which one they mean: ${GUARDIAN_REFS.join(', ')}.`);
  const ref = among(GUARDIAN_REFS, raw.ref, 'which.ref'), places = raw.places === undefined ? undefined : placesIn(raw.places, 'which.places');
  if (ref === 'PLACES' && !places) return refuse('PLACES_REQUIRED', 'which.places', 'The numbers they said, from the list FloFi showed last.');
  if (places && ref !== 'PLACES' && ref !== 'CARD') return refuse('FIELD_NOT_TAKEN', 'which.places', 'places goes with PLACES, or with CARD when several cards are on screen.');
  const except = raw.except === undefined ? undefined : fieldsOf(raw.except, 'which.except.', [...WHERE, 'places']), { places: apart, ...rest } = except ?? {};
  return { ref, ...places ? { places } : {}, ...raw.all !== undefined && flagOf(raw.all, 'which.all') ? { all: true as const } : {}, ...except ? { except: { ...whereOf(rest, 'which.except.'), ...apart === undefined ? {} : { places: placesIn(apart, 'which.except.places') } } } : {} };
}
/** What each step takes besides its name. A number beside another step would be lost. */
const OF_STEP: Readonly<Partial<Record<GuardianRecipe['kind'], readonly string[]>>> = { REPAY: ['untilMetric', 'until'], ADD_COLLATERAL: ['untilMetric', 'until'], REBALANCE: ['rangePercent', 'slippagePercent'], CONVERT: ['coin', 'slippagePercent'], SUPPLY: ['keep'] };
const PREPARE = ['step', 'untilMetric', 'until', 'rangePercent', 'slippagePercent', 'coin', 'keep', 'said'] as const;
function prepareOf(value: unknown, path: string): GuardianPrepareAsk {
  const all = fieldsOf(value, path, PREPARE);
  if (all.step === undefined) return refuse('STEP_REQUIRED', `${path}step`, `Say what to prepare: ${GUARDIAN_STEPS.join(', ')}.`);
  const step = among(GUARDIAN_STEPS, all.step, `${path}step`), raw = fieldsOf(value, path, ['step', 'said', ...OF_STEP[step] ?? []], PREPARE), number = (key: 'until' | 'rangePercent' | 'slippagePercent' | 'keep') => raw[key] === undefined ? {} : { [key]: decimalOf(raw[key], `${path}${key}`) };
  const numbers = { ...number('until'), ...number('rangePercent'), ...number('slippagePercent'), ...number('keep') } as Pick<GuardianPrepareAsk, 'until' | 'rangePercent' | 'slippagePercent' | 'keep'>, one = [numbers.until, numbers.rangePercent, numbers.keep, numbers.slippagePercent].filter(item => item !== undefined);
  const untilMetric = raw.untilMetric === undefined ? undefined : among(['HEALTH_FACTOR', 'LTV'] as const, raw.untilMetric, `${path}untilMetric`); percentOf(untilMetric, numbers.until, `${path}until`);
  return { step, ...untilMetric ? { untilMetric } : {}, ...numbers, ...raw.coin ? { coin: among(['USDC', 'USDT'] as const, raw.coin, `${path}coin`) } : {},
    ...raw.said === undefined ? {} : { said: quoted(raw.said, one.length === 1 ? one[0] : undefined, `${path}said`, untilMetric) } };
}
const CONDITION_FIELDS = ['metric', 'comparison', 'threshold', 'said', 'sinceFirstCheck', 'otherNetworks', 'minTvlUsd'] as const;
function conditionOf(value: unknown, path: string): GuardianConditionAsk {
  const raw = fieldsOf(value, path, CONDITION_FIELDS), metric = among(GUARDIAN_METRICS, raw.metric, `${path}metric`), comparison = raw.comparison === undefined ? undefined : among(COMPARISONS, raw.comparison, `${path}comparison`), threshold = percentOf(metric, raw.threshold === undefined ? undefined : decimalOf(raw.threshold, `${path}threshold`, true), `${path}threshold`);
  const moved = raw.sinceFirstCheck !== undefined && flagOf(raw.sinceFirstCheck, `${path}sinceFirstCheck`), minTvlUsd = raw.minTvlUsd === undefined ? undefined : decimalOf(raw.minTvlUsd, `${path}minTvlUsd`);
  // "Fell by 20%" is at most -20 from the first check. At most 20 is true of nearly everything, and nobody asks for it.
  if (moved && threshold !== undefined && comparison && (comparison === 'LT' || comparison === 'LTE') !== threshold.startsWith('-')) return refuse('CHANGE_SIGN', `${path}threshold`, 'From the first check, a fall is LTE with a negative number and a rise is GTE with a positive one.');
  return { metric, ...comparison ? { comparison } : {}, ...threshold === undefined ? {} : { threshold }, ...raw.said === undefined ? {} : { said: quoted(raw.said, threshold, `${path}said`, metric) }, ...moved ? { sinceFirstCheck: true as const } : {},
    ...raw.otherNetworks ? { otherNetworks: manyOf(MARKET_NETWORKS, raw.otherNetworks, `${path}otherNetworks`) } : {}, ...minTvlUsd === undefined ? {} : { minTvlUsd } };
}
function duringOf(value: unknown, path: string): GuardianDuring {
  const raw = fieldsOf(value, path, ['weekdays', 'from', 'to']), no = (field: string, detail: string) => refuse('WINDOW_INVALID', path + field, detail);
  const weekdays = raw.weekdays === undefined ? undefined : [...new Set(listed(raw.weekdays, `${path}weekdays`, 7).map((day, i) => wholeOf(day, `${path}weekdays[${i}]`, 1, 7)))].sort((a, b) => a - b), from = raw.from ?? '00:00', to = raw.to ?? '24:00';
  if (!validTime(from)) return no('from', 'A time such as 09:00.');
  if (typeof to !== 'string' || to !== '24:00' && !validTime(to) || to === from) return no('to', 'A time such as 18:00, or 24:00, and not the same as from.');
  return (weekdays?.length ?? 7) === 7 && from === '00:00' && to === '24:00' ? no('weekdays', 'Every day at every hour is no limit: leave during out.') : { ...weekdays ? { weekdays } : {}, ...raw.from === undefined ? {} : { from }, ...raw.to === undefined ? {} : { to } };
}
const SETTINGS = ['mode', 'conditions', 'join', 'sustainedMinutes', 'during', 'checkEveryMinutes', 'cooldownMinutes', 'tellWhenOver', 'telegram', 'name', 'prepare', 'timesSaid'] as const;
const RANGES: Readonly<Record<(typeof TIMES)[number], readonly [number, number]>> = { sustainedMinutes: [5, EXPRESSION_LIMITS.sustainedMinutes], checkEveryMinutes: [5, 1_440], cooldownMinutes: [0, GUARDIAN_LIMITS.cooldownMinutes] };
function settingsOf(raw: Raw, path: string): GuardianSettingsAsk {
  const conditions = raw.conditions === undefined ? undefined : !Array.isArray(raw.conditions) ? refuse('FIELD_INVALID', `${path}conditions`, 'Expected a list.')
    : raw.conditions.length > GUARDIAN_LIMITS.predicates ? refuse('CONDITIONS_TOO_MANY', `${path}conditions`, `One Guardian compares at most ${GUARDIAN_LIMITS.predicates} figures.`) : raw.conditions.map((item, i) => conditionOf(item, `${path}conditions[${i}].`));
  const times = Object.fromEntries(TIMES.flatMap(key => raw[key] === undefined ? [] : [[key, key === 'sustainedMinutes' && (raw[key] === 0 || raw[key] === '0') ? 0 : wholeOf(raw[key], path + key, ...RANGES[key])]])), name = raw.name === undefined ? undefined : typeof raw.name === 'string' && display(raw.name.trim(), 80) ? raw.name.trim() : refuse('NAME_INVALID', `${path}name`, 'The name they said, at most 80 characters.');
  const told = raw.timesSaid === undefined ? undefined : fieldsOf(raw.timesSaid, `${path}timesSaid.`, TIMES);
  return { ...raw.mode === undefined ? {} : { mode: among(GUARDIAN_MODES, raw.mode, `${path}mode`) }, ...conditions ? { conditions } : {}, ...raw.join === undefined ? {} : { join: among(['ALL', 'ANY'] as const, raw.join, `${path}join`) }, ...times, ...raw.during === undefined ? {} : { during: duringOf(raw.during, `${path}during.`) },
    ...raw.tellWhenOver === undefined ? {} : { tellWhenOver: flagOf(raw.tellWhenOver, `${path}tellWhenOver`) }, ...raw.telegram === undefined ? {} : { telegram: flagOf(raw.telegram, `${path}telegram`) }, ...name === undefined ? {} : { name },
    ...raw.prepare === undefined ? {} : { prepare: prepareOf(raw.prepare, `${path}prepare.`) }, ...told ? { timesSaid: Object.fromEntries(Object.entries(told).map(([key, item]) => [key, textOf(item, `${path}timesSaid.${key}`)])) } : {} };
}
function askOf(value: unknown, path: string): GuardianAsk {
  const raw = fieldsOf(value, path, ['type', 'wallets', 'networks', 'protocols', 'assets', ...SETTINGS]);
  if (raw.type === undefined) return refuse('TYPE_REQUIRED', `${path}type`, `What it watches: ${GUARDIAN_TYPES.join(', ')}. Ask the person when it is not clear.`);
  const { networks, protocols, assets } = raw, where = whereOf({ networks, protocols, assets }, path);
  const ask: GuardianAsk = { type: among(GUARDIAN_TYPES, raw.type, `${path}type`), ...raw.wallets === undefined ? {} : { wallets: among(['ALL'] as const, raw.wallets, `${path}wallets`) }, ...where, ...settingsOf(raw, path) };
  must(guardianSaidOf(ask, path));
  return ask;
}
function thresholdOf(value: unknown, path: string): GuardianThresholdAsk {
  const raw = fieldsOf(value, path, ['metric', 'comparison', 'value', 'unit', 'from', 'said']), metric = raw.metric === undefined ? undefined : among(GUARDIAN_METRICS, raw.metric, `${path}metric`);
  if (raw.value === undefined) return refuse('THRESHOLD_REQUIRED', `${path}value`, 'The new number.');
  if (metric === 'IN_RANGE') return refuse('THRESHOLD_NOT_TAKEN', `${path}metric`, 'IN_RANGE has no number.');
  const usual = metric && guardianMetricUnit(metric), unit = raw.unit === undefined ? usual === 'STATE' ? undefined : usual : among(GUARDIAN_UNITS, raw.unit, `${path}unit`), number = percentOf(metric, decimalOf(raw.value, `${path}value`), `${path}value`);
  if (!unit) return refuse('UNIT_REQUIRED', `${path}unit`, 'RATIO for a bare number, PERCENT, POINTS (percentage points), USD or ASSET.');
  if (metric && unit !== usual && unit !== guardianChange(metric) && !(unit === 'PERCENT' && usual === 'POINTS')) return refuse('UNIT_NOT_OF_METRIC', `${path}unit`, `${metric} is in ${usual}.`);
  return { value: number, unit, ...metric ? { metric } : {}, ...raw.comparison === undefined ? {} : { comparison: among(COMPARISONS, raw.comparison, `${path}comparison`) }, ...raw.from === undefined ? {} : { from: decimalOf(raw.from, `${path}from`) }, ...raw.said === undefined ? {} : { said: quoted(raw.said, number, `${path}said`, metric) } };
}
/** What an edit sets. Of which kind the Guardian is, only the person's own page knows, so it is enough that one kind can take it. */
function setOf(value: unknown, types: readonly GuardianType[]): GuardianSet {
  const raw = fieldsOf(value, 'set.', ['threshold', ...SETTINGS]), threshold = raw.threshold === undefined ? undefined : thresholdOf(raw.threshold, 'set.threshold.'), set: GuardianSet = { ...settingsOf(raw, 'set.'), ...threshold ? { threshold } : {} };
  if (threshold && set.conditions) return refuse('CONDITION_TWICE', 'set.threshold', 'threshold changes one number and keeps the rest; conditions is the whole condition. Send one of them.');
  if (set.sustainedMinutes && set.checkEveryMinutes && set.sustainedMinutes < set.checkEveryMinutes) return must(REFUSED_TIME('set.'));
  if (set.join && !set.conditions) return refuse('CONDITIONS_REQUIRED', 'set.conditions', 'join is of the conditions: send the conditions too, whole.');
  const tried = types.map(type => guardianChangeOf(set, type, [], guardianPreset(type).expression, 'set.')), other = (read: GuardianMade<GuardianSaid>) => !read.ok && (read.code === 'METRIC_NOT_OF_TYPE' || read.code === 'STEP_NOT_OF_TYPE');
  if (!tried.some(read => read.ok)) must(tried.find(read => !other(read)) ?? tried[0]!);
  return set;
}
/** The kind a step belongs to when nothing else says it: the first that prepares it. */
export const typeOfStep = (step: GuardianRecipe['kind']): GuardianType => GUARDIAN_TYPES.find(type => GUARDIAN_RECIPES[type].includes(step))!;
function preparingOf(raw: Raw, about: About): GuardianCall {
  const prepare = raw.prepare === undefined ? undefined : prepareOf(raw.prepare, 'prepare.'), type = raw.type === undefined ? undefined : among(GUARDIAN_TYPES, raw.type, 'type');
  if (raw.continueRebalance !== undefined && flagOf(raw.continueRebalance, 'continueRebalance')) {
    // It opens as it was asked for when its exit was prepared: another width would be another request.
    if (prepare && (prepare.step !== 'REBALANCE' || prepare.rangePercent !== undefined || prepare.slippagePercent !== undefined)) return refuse('FIELD_NOT_TAKEN', 'prepare', 'The new position opens as it was asked for with the exit: send continueRebalance alone.');
    return { op: 'PREPARE', continueRebalance: true };
  }
  if (!prepare && !about.which) return refuse('STEP_REQUIRED', 'prepare.step', `Say what to prepare: ${GUARDIAN_STEPS.join(', ')}.`);
  const named = about.where?.types ?? [];
  if (type && named.length && !named.includes(type)) return refuse('FIELD_INVALID', 'type', 'type and where.types say two kinds: send the one they mean.');
  if (prepare && !type && named.length && !named.some(item => GUARDIAN_RECIPES[item].includes(prepare.step))) return refuse('STEP_NOT_OF_TYPE', 'prepare.step', `A ${named.join(' or ')} position has no ${prepare.step}. Ask the person which one they mean.`);
  if (!about.which && about.where?.state) return refuse('WHICH_REQUIRED', 'which', 'state is of a Guardian: say in which which one they mean.');
  const elsewhere = about.where?.protocols?.find(name => !isOn(name, about.where?.networks ?? []));
  if (elsewhere) return refuse('PROTOCOL_NOT_ON_NETWORK', 'where.networks', `${elsewhere} has no positions there. Ask the person which one they mean.`);
  const kind = prepare && (type ?? about.where?.types?.find(item => GUARDIAN_RECIPES[item].includes(prepare.step)) ?? typeOfStep(prepare.step));
  if (prepare && kind) {
    const recipe = guardianRecipe(kind, prepare, about.where?.networks ?? []);
    // The step of a Guardian has a goal of its own. Of a position, how far to go is the person's to say.
    if (!recipe.ok && !(about.which && recipe.code === 'GOAL_REQUIRED' && prepare.until === undefined)) must(recipe);
    if (prepare.untilMetric === 'HEALTH_FACTOR' && withoutHealth(about.where?.protocols ?? [], about.where?.networks ?? [])) return refuse('HEALTH_FACTOR_ONLY_ON_AAVE', 'prepare.untilMetric', 'Only Aave states a health factor. Elsewhere the goal is an LTV: ask the person for it.');
  }
  return { op: 'PREPARE', ...about, ...type ? { type } : {}, ...prepare ? { prepare } : {} };
}
const TAKES: Readonly<Record<(typeof GUARDIAN_CALL_OPS)[number], readonly string[]>> = { LIST: ['which', 'where'], ATTENTION: ['which', 'where'], STATUS: ['which', 'where'], HISTORY: ['which', 'where', 'days', 'alertsOnly'], CREATE: ['guardians'], EDIT: ['which', 'where', 'set'],
  PAUSE: ['which', 'where'], RESUME: ['which', 'where'], DELETE: ['which', 'where'], PREPARE: ['which', 'where', 'type', 'prepare', 'continueRebalance'], DISMISS: [] };
const FIELDS = [...new Set(Object.values(TAKES).flat())];
function callOf(value: unknown): GuardianCall {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return refuse('CALL_INVALID', 'arguments', 'Expected an object with op.');
  const op = GUARDIAN_CALL_OPS.find(item => item === (value as Raw).op) ?? refuse('OP_INVALID', 'op', `One of ${GUARDIAN_CALL_OPS.join(', ')}.`), { op: _op, ...raw } = fieldsOf(value, '', ['op', ...TAKES[op]], FIELDS); void _op;
  const about: About = { ...raw.which === undefined ? {} : { which: whichOf(raw.which) }, ...raw.where === undefined ? {} : { where: whereOf(raw.where, 'where.') } };
  switch (op) {
    case 'DISMISS': return { op };
    case 'LIST': case 'ATTENTION': case 'STATUS': return { op, ...about };
    case 'HISTORY': return { op, ...about, ...raw.days === undefined ? {} : { days: wholeOf(raw.days, 'days', 1, 365) }, ...raw.alertsOnly !== undefined && flagOf(raw.alertsOnly, 'alertsOnly') ? { alertsOnly: true as const } : {} };
    case 'CREATE': {
      if (!Array.isArray(raw.guardians)) return refuse('GUARDIANS_REQUIRED', 'guardians', 'One item for each Guardian to create.');
      if (raw.guardians.length > GUARDIAN_CARDS_MAX) return refuse('GUARDIANS_TOO_MANY', 'guardians', `At most ${GUARDIAN_CARDS_MAX} at once.`);
      // One sent twice is one.
      return { op, guardians: [...new Map(raw.guardians.map((item, i) => askOf(item, `guardians[${i}].`)).map(ask => [JSON.stringify(ask), ask])).values()] };
    }
    case 'PREPARE': return preparingOf(raw, about);
    case 'EDIT': case 'PAUSE': case 'RESUME': case 'DELETE': {
      if (!about.which) return refuse('WHICH_REQUIRED', 'which', `Say which one they mean: ${GUARDIAN_REFS.join(', ')}.`);
      const { which, where } = about, chosen = { which, ...where ? { where } : {} };
      return op === 'EDIT' ? { op, ...chosen, ...raw.set === undefined ? {} : { set: setOf(raw.set, where?.types ?? GUARDIAN_TYPES) } } : { op, ...chosen };
    }
  }
}
/** The one reader of a Guardian call: whole and in FloFi's own spelling, or the first thing the model has to correct or to ask. */
export function readGuardianCall(value: unknown): GuardianCallRead {
  try { return { ok: true, call: callOf(value) }; } catch (cause) {
    if (!(cause instanceof Refused)) return { ok: false, code: 'CALL_INVALID', field: 'arguments', detail: 'This is no Guardian call.' };
    const { code, field, detail } = cause.refusal; return { ok: false, code, field, detail };
  }
}
