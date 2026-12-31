// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001: a Guardian is an automation rule that watches the owner's positions or assets one by one. It is not a second engine: the rule
 * is a PRICE_TRIGGER without an action, kept, scheduled, evaluated, notified and archived by the same tables, worker and operations. What makes it a Guardian is
 * `definition.guardian`, read here and nowhere else.
 *
 *   one rule per wallet     a rule belongs to one proven wallet, so a Guardian over several wallets is one rule in each, sharing `id`
 *   one state per target    each position, deposit or asset arms, fires, cools down and recovers by itself (`trigger_state.guard`)
 *   one condition grammar   the tree, the three truths and the sustained clocks of `expression.ts`; only the comparisons are a Guardian's own, because they are
 *                           about "each position" and not about one that is named
 *   three modes             MONITOR records, NOTIFY also tells the owner, PREPARE also offers a workflow that is built when the owner opens it
 *
 * Nothing here, in any mode, signs, submits or approves anything. A stored Guardian this version cannot read is never evaluated and never treated as another rule.
 * Pure: no I/O, no server or browser import. Safe for the browser bundle and for the worker (erasable TypeScript only).
 */
import type { Language } from '../i18n/language.ts';
import { targetAllocationOf, type TargetAllocation } from './allocation.ts';
import { canonicalDecimal, compareDecimals, PERCENT_THRESHOLD_SCALE } from './decimal.ts';
import { closed, compared, conditionNetwork, COMPARISONS, inUnit, leavesOf, networkName, readable, readTree, say, thresholdOf, treeText, type Comparison, type MetricRule, type MetricUnit, type Raw,
  type Reading, type Tree, type TreeRead, type Truth } from './expression.ts';
import { assertSchedule, scheduleShape, type ScheduleShape } from './schedule.ts';

export const GUARDIAN_VERSION = 1 as const;
export const GUARDIAN_TYPES = ['LENDING', 'LIQUIDITY', 'STABLECOIN', 'YIELD', 'IDLE', 'REWARDS'] as const;
/**
 * BUILD-FLOFI-STRATEGY-INTELLIGENCE-002 (P05): the types above are what every form, link and tool writes a condition for. ALLOCATION is a Guardian too, stored, checked, told and listed like the others, and its question is
 * always the same one: how far a portfolio is from its owner's target. So it has a target and a schedule in the place of a condition to write, and is made from the chat's own tool.
 */
export const WATCHED_TYPES = [...GUARDIAN_TYPES, 'ALLOCATION'] as const;
export type GuardianType = (typeof WATCHED_TYPES)[number];
export const GUARDIAN_MODES = ['MONITOR', 'NOTIFY', 'PREPARE'] as const;
export type GuardianMode = (typeof GUARDIAN_MODES)[number];
/** What one check looks at, one by one. POSITION: a whole position (an Aave account on one network is one). DEPOSIT: one supplied asset of a position. ASSET: one asset of the wallet. PORTFOLIO: everything available in the wallets of its scope, as one. */
export type GuardianTarget = 'POSITION' | 'DEPOSIT' | 'ASSET' | 'PORTFOLIO';
export const GUARDIAN_TARGET: Readonly<Record<GuardianType, GuardianTarget>> = Object.freeze({ LENDING: 'POSITION', LIQUIDITY: 'POSITION', STABLECOIN: 'ASSET', YIELD: 'DEPOSIT', IDLE: 'ASSET', REWARDS: 'POSITION', ALLOCATION: 'PORTFOLIO' });
/**
 * What one Guardian of one wallet follows at most: each target needs its own state in `trigger_state` (1024 bytes, migration 0010). The rest are counted and said, never dropped in silence.
 */
export const GUARDIAN_LIMITS = Object.freeze({ targets: 10, wallets: 6, predicates: 4, cooldownMinutes: 44_640 });

// ── What a Guardian compares ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
export type GuardianMetric = 'HEALTH_FACTOR' | 'LTV' | 'LIQUIDATION_DISTANCE' | 'COLLATERAL_USD' | 'DEBT_USD' | 'BORROW_APY' | 'SUPPLY_APY' | 'CLAIMABLE_USD' | 'MARKET_LIQUIDITY_USD'
  | 'IN_RANGE' | 'RANGE_DISTANCE' | 'POSITION_USD' | 'POOL_APY' | 'IMPERMANENT_LOSS' | 'POOL_TVL_USD' | 'FEES_USD' | 'FEES_EARNED_USD' | 'PEG_DEVIATION' | 'EXPOSURE_USD'
  | 'MARKET_APY' | 'MARKET_APY_BASE' | 'MARKET_APY_REWARD' | 'MARKET_TVL_USD' | 'BETTER_APY' | 'AVAILABLE_BALANCE' | 'AVAILABLE_USD' | 'BEST_APY' | 'ALLOCATION_DRIFT';
/** `change`: the comparison may be on how far the figure moved since the Guardian first read it, in percentage points (a rate) or in percent of what it was (an amount). */
type GuardianMetricRule = MetricRule & { readonly types: readonly GuardianType[]; readonly change?: 'POINTS' | 'PERCENT'; /** Compares with other markets, so it takes `market`. */ readonly markets?: true };
const USD = '1000000000000000', RATE = '100000', percent = PERCENT_THRESHOLD_SCALE;
const usd = (types: readonly GuardianType[], change = false): GuardianMetricRule => ({ unit: 'USD', private: true, digits: 2, floor: '0', max: USD, types, ...change ? { change: 'PERCENT' as const } : {} });
const rate = (types: readonly GuardianType[], markets = false): GuardianMetricRule => ({ unit: 'PERCENT', private: true, digits: percent, floor: '-100', max: RATE, types, ...markets ? { markets: true as const } : { change: 'POINTS' as const } });
const RULES: Readonly<Record<GuardianMetric, GuardianMetricRule>> = Object.freeze({
  /** Aave's own ratio; no other protocol states one. */ HEALTH_FACTOR: { unit: 'RATIO', private: true, digits: percent, above: '0', max: '1000', types: ['LENDING'] },
  /** Each protocol's own. */ LTV: { unit: 'PERCENT', private: true, digits: percent, floor: '0', max: '1000', types: ['LENDING'] },
  /** (limit − LTV) / limit: the one risk figure that means the same on every lending protocol. */ LIQUIDATION_DISTANCE: { unit: 'PERCENT', private: true, digits: percent, above: '-1000', ceiling: '100', max: '100', types: ['LENDING'] },
  COLLATERAL_USD: usd(['LENDING'], true), DEBT_USD: usd(['LENDING'], true),
  /** The highest rate among the debts of the position. */ BORROW_APY: rate(['LENDING']),
  /** The rate of the deposits, weighted by their value. */ SUPPLY_APY: rate(['LENDING']),
  /** Rewards the protocol's own program says can be claimed now: Aave's and Kamino's on a loan, Raydium's on a pool position (`CLAIMS_OF`). */ CLAIMABLE_USD: usd(['LENDING', 'LIQUIDITY']),
  /** What can still be borrowed or withdrawn from the position's market: the lowest among the markets of its deposits. */ MARKET_LIQUIDITY_USD: usd(['LENDING', 'YIELD'], true),
  /** 1 in range, 0 out of range. */ IN_RANGE: { unit: 'STATE', private: true, digits: 0, max: '1', types: ['LIQUIDITY'] },
  /** How far the pool price is from the nearest bound, in percent of the pool price; 0 when it is outside. */ RANGE_DISTANCE: { unit: 'PERCENT', private: true, digits: percent, floor: '0', max: '100000', types: ['LIQUIDITY'] },
  /** What the pool's liquidity earned in fees in the last 24 hours, a year of it, over what the pool holds. Of the pool: a position earns more while it is in range and narrower, and nothing out of it. */
  POOL_APY: { unit: 'PERCENT', private: true, digits: percent, floor: '0', max: RATE, types: ['LIQUIDITY'] },
  /** How much less the position's tokens are worth than the ones that opened it would be now, at the pool's own price. Fees are not in it. */ IMPERMANENT_LOSS: { unit: 'PERCENT', private: true, digits: percent, floor: '0', ceiling: '100', max: '100', types: ['LIQUIDITY'] },
  POSITION_USD: usd(['LIQUIDITY'], true), POOL_TVL_USD: usd(['LIQUIDITY'], true), FEES_USD: usd(['LIQUIDITY', 'REWARDS']),
  /** The fees FloFi collected from a position opened in it, and the ones waiting there, at today's prices. It says what it counts: fees collected elsewhere are not in it, and leave no trace here. */ FEES_EARNED_USD: usd(['LIQUIDITY']),
  PEG_DEVIATION: { unit: 'PERCENT', private: false, digits: percent, above: '0', max: '1000', types: ['STABLECOIN'] },
  /** The coin in the wallet, supplied and in pools, now. */ EXPOSURE_USD: usd(['STABLECOIN']),
  MARKET_APY: rate(['YIELD']), MARKET_APY_BASE: rate(['YIELD']), MARKET_APY_REWARD: rate(['YIELD']), MARKET_TVL_USD: usd(['YIELD'], true),
  /** The highest rate FloFi can use for the same asset elsewhere, minus this deposit's rate, in percentage points. */
  BETTER_APY: { unit: 'POINTS', private: true, digits: percent, above: '-100000', max: RATE, types: ['YIELD'], markets: true },
  /** Balance minus the gas reserve and what open workflows need. */ AVAILABLE_BALANCE: { unit: 'ASSET', private: true, digits: 18, floor: '0', max: '1000000000000000000000000', types: ['IDLE'] },
  AVAILABLE_USD: usd(['IDLE']), /** The highest rate FloFi can use for the asset. */ BEST_APY: rate(['IDLE'], true),
  /** How far the farthest asset is from its target, in percentage points of what is available in the wallets. */ ALLOCATION_DRIFT: { unit: 'POINTS', private: true, digits: percent, above: '0', max: '100', types: ['ALLOCATION'] },
});
/** The protocols whose rewards to claim FloFi reads, by the kind of Guardian that watches them. Jupiter Lend pays them into the deposit; the pools FloFi opens positions in pay none it reads. */
export const CLAIMS_OF: Readonly<Partial<Record<GuardianType, readonly string[]>>> = Object.freeze({ LENDING: Object.freeze(['Aave V3', 'Kamino Lend']), LIQUIDITY: Object.freeze(['Raydium CLMM']) });
export const GUARDIAN_METRICS: readonly GuardianMetric[] = Object.freeze(Object.keys(RULES) as GuardianMetric[]);
/** The ones a form, a link or a tool writes a condition of (`GUARDIAN_TYPES`). */
export const AUTHORED_METRICS: readonly GuardianMetric[] = Object.freeze(GUARDIAN_METRICS.filter(metric => RULES[metric].types.some(type => type !== 'ALLOCATION')));
export const guardianMetrics = (type: GuardianType): readonly GuardianMetric[] => GUARDIAN_METRICS.filter(metric => RULES[metric].types.includes(type));
export const guardianMetricUnit = (metric: GuardianMetric): MetricUnit => RULES[metric].unit;
export const guardianChange = (metric: GuardianMetric): 'POINTS' | 'PERCENT' | null => RULES[metric].change ?? null;
export const comparesMarkets = (metric: GuardianMetric): boolean => RULES[metric].markets === true;
/** Which other markets count: `networks` empty means the asset's own network only, so moving there needs no bridge. */
export type MarketChoice = { readonly networks: readonly string[]; readonly minTvlUsd: string | null };
/** `change`: compared with the figure of the first check (`trigger_state.guard`), signed. `value` is then in points or percent. */
export type GuardianPredicate = { readonly op: 'IS'; readonly id: string; readonly metric: GuardianMetric; readonly comparison: Comparison; readonly value: string; readonly change?: true; readonly market?: MarketChoice };
export type GuardianExpression = Tree<GuardianPredicate>;

const fail = (code: string): never => { throw new Error(code); };
const CHANGE_RULE: Readonly<Record<'POINTS' | 'PERCENT', MetricRule>> = { POINTS: { unit: 'POINTS', private: true, digits: percent, above: '-100000', max: RATE }, PERCENT: { unit: 'PERCENT', private: true, digits: percent, above: '-100', max: RATE } };
const networksOf = (value: unknown): readonly string[] => !Array.isArray(value) || value.length > 5 || new Set(value).size !== value.length ? fail('GUARDIAN_SCOPE_INVALID') : value.map(conditionNetwork).sort();
const amountOf = (value: unknown, max: string, digits: number): string => {
  const text = typeof value === 'string' && value.length <= 48 ? canonicalDecimal(value) : null;
  return text !== null && compareDecimals(text, '0') === 1 && compareDecimals(text, max) !== 1 && (text.split('.')[1]?.length ?? 0) <= digits ? text : fail('CONDITION_THRESHOLD_INVALID');
};
function predicateOf(node: Raw, type: GuardianType): GuardianPredicate {
  const metric = node.metric as GuardianMetric;
  if (typeof metric !== 'string' || !Object.hasOwn(RULES, metric)) return fail('CONDITION_METRIC_UNKNOWN');
  const rule = RULES[metric], raw = closed(node, ['op', 'id', 'metric', 'comparison', 'value'], ['change', 'market']);
  if (!rule.types.includes(type) || (raw.change !== undefined && (raw.change !== true || !rule.change)) || (rule.markets === true) !== (raw.market !== undefined)) return fail('GUARDIAN_CONDITION_INVALID');
  const comparison = COMPARISONS.includes(raw.comparison as Comparison) ? raw.comparison as Comparison : fail('GUARDIAN_CONDITION_INVALID');
  const limits = raw.change ? CHANGE_RULE[rule.change!] : rule, value = thresholdOf(limits, comparison, raw.value, limits.digits);
  // "Changed by 0" is always or never true of a figure that moves.
  if (raw.change && compareDecimals(value, '0') === 0) return fail('CONDITION_THRESHOLD_INVALID');
  const choice = rule.markets ? closed(raw.market, ['networks', 'minTvlUsd']) : null;
  return { op: 'IS', id: raw.id as string, metric, comparison, value, ...raw.change ? { change: true as const } : {},
    ...choice ? { market: { networks: networksOf(choice.networks), minTvlUsd: choice.minTvlUsd === null ? null : amountOf(choice.minTvlUsd, USD, 2) } } : {} };
}
/** A Guardian's condition in its canonical form, or the closed code of its first problem. The grammar and its limits are the ones of every other condition. */
export function readGuardianExpression(value: unknown, type: GuardianType): TreeRead<GuardianPredicate> {
  const read = readTree(value, node => predicateOf(node, type));
  return read.ok && leavesOf(read.expression.root).length > GUARDIAN_LIMITS.predicates ? { ok: false, code: 'CONDITION_TOO_COMPLEX' } : read;
}

// ── What it watches, and what it may prepare ─────────────────────────────────────────────────────────────────────────────────────────────
/** An asset as a portfolio snapshot names it: `<network>:<lowercase address | mint | native>`. */
const ASSET_KEY = /^[a-z][a-z-]{1,30}:(?:native|0x[0-9a-f]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})$/, POSITION_ID = /^[A-Za-z0-9][A-Za-z0-9 :._/-]{0,159}$/, PROTOCOL = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$/;
export type GuardianScope =
  /** One position, named by the snapshot that listed it. `asset`: one deposit of it (YIELD only). It never grows to another one. */
  | { readonly kind: 'POSITION'; readonly network: string; readonly protocol: string; readonly positionId: string; readonly asset: string | null }
  /** Everything of this kind in the rule's own wallet, new ones included. An empty list means no filter. Never another wallet, and never a network or protocol FloFi does not read. */
  | { readonly kind: 'WALLET'; readonly networks: readonly string[]; readonly protocols: readonly string[]; readonly assets: readonly string[] }
  /** What is available in these wallets against a target. The rule lives in one of them, and the others are its account's: each is asked for again at every check. `only`: nothing but the assets of the target counts. */
  | { readonly kind: 'PORTFOLIO'; readonly wallets: readonly GuardianOwner[]; readonly target: TargetAllocation; readonly only: boolean };
/** The networks, protocols and assets a scope names, each empty where it names none. A portfolio names none: it is of wallets, wherever what they hold is. */
export const scopeNames = (scope: GuardianScope): { readonly networks: readonly string[]; readonly protocols: readonly string[]; readonly assets: readonly string[] } => scope.kind === 'WALLET' ? scope
  : scope.kind === 'POSITION' ? { networks: [scope.network], protocols: [scope.protocol], assets: scope.asset === null ? [] : [scope.asset] } : { networks: [], protocols: [], assets: [] };
export type GuardianOwner = { readonly namespace: 'eip155' | 'solana'; readonly address: string };
/** Where collected fees can be sent: native ETH on Arbitrum One. */
export const COLLECT_DESTINATIONS = ['arbitrum-one:native'] as const;
export type GuardianRecipe =
  /** Repay, or add collateral, until the position reaches the owner's own target. */ | { readonly kind: 'REPAY' | 'ADD_COLLATERAL'; readonly target: { readonly metric: 'HEALTH_FACTOR' | 'LTV'; readonly value: string } }
  | { readonly kind: 'WITHDRAW' | 'COLLECT' | 'EXIT' | 'MIGRATE' }
  /** Around the pool price at the time: the same width as now, or a width the owner chose. FloFi never calls one better. */
  | { readonly kind: 'REBALANCE'; readonly range: { readonly kind: 'KEEP_WIDTH' } | { readonly kind: 'PERCENT'; readonly percent: string }; readonly slippageBps: number }
  /** `to`: an asset key on the same network. */ | { readonly kind: 'CONVERT'; readonly to: Readonly<Record<string, string>>; readonly slippageBps: number }
  /** `keep`: units of the asset that stay in the wallet. */ | { readonly kind: 'SUPPLY'; readonly keep: string }
  /**
   * BUILD-FLOFI-CLAIM-AND-YIELD-AUTOMATION-001: collect the fees, then send exactly what that collection paid to another network, where it arrives as one asset: two
   * workflows, each signed by its owner. `to`: that asset, by its key.
   */
  | { readonly kind: 'COLLECT_BRIDGE'; readonly to: (typeof COLLECT_DESTINATIONS)[number] }
  /** The swaps that bring the portfolio to its target, one workflow for each wallet and network. */ | { readonly kind: 'ALLOCATE'; readonly slippageBps: number };
export const GUARDIAN_RECIPES: Readonly<Record<GuardianType, readonly GuardianRecipe['kind'][]>> = Object.freeze({ LENDING: ['REPAY', 'ADD_COLLATERAL', 'WITHDRAW'], LIQUIDITY: ['REBALANCE', 'EXIT', 'COLLECT', 'COLLECT_BRIDGE'],
  STABLECOIN: ['CONVERT'], YIELD: ['MIGRATE', 'WITHDRAW'], IDLE: ['SUPPLY'], REWARDS: ['COLLECT', 'COLLECT_BRIDGE'], ALLOCATION: ['ALLOCATE'] });
/** The pools each of these can act on. A new range is planned for a pool FloFi can open again around the price; what is collected is sent on from the pools of Solana. */
export const POOLS_OF: Readonly<Partial<Record<GuardianRecipe['kind'], readonly string[]>>> = Object.freeze({ REBALANCE: ['Uniswap V3', 'Orca Whirlpools'], EXIT: ['Uniswap V3', 'Orca Whirlpools', 'Meteora DLMM'], COLLECT: ['Uniswap V3', 'Orca Whirlpools', 'Meteora DLMM'],
  COLLECT_BRIDGE: ['Orca Whirlpools', 'Meteora DLMM'] });
/** Whether a recipe can act on anything a scope names, in wallets of these kinds. What is about no pool is not asked here. */
export function recipeReaches(kind: GuardianRecipe['kind'], scope: GuardianScope, namespaces: readonly GuardianOwner['namespace'][] = ['eip155', 'solana']): boolean {
  const pools = POOLS_OF[kind], { networks, protocols } = scopeNames(scope);
  return !pools || pools.some(name => { const solana = name !== 'Uniswap V3';
    return namespaces.includes(solana ? 'solana' : 'eip155') && (!protocols.length || protocols.includes(name)) && (!networks.length || networks.some(network => (network === 'solana') === solana)); });
}
export type Guardian = {
  readonly version: typeof GUARDIAN_VERSION;
  /** Shared by the rules of one Guardian over several wallets. */ readonly id: string;
  /** The FloFi account that held the wallet when the Guardian was created, or null for a wallet of no account. The wallet leaving that account ends the monitoring. */ readonly account: string | null;
  readonly type: GuardianType; readonly mode: GuardianMode; readonly scope: GuardianScope; readonly expression: GuardianExpression;
  /** Between two alerts of the same target. A crossing inside it is not lost: it is told when the time ends, if it still holds. */ readonly cooldownMinutes: number;
  /** Whether the owner is told that an alert is over. */ readonly recovery: boolean;
  readonly recipe: GuardianRecipe | null;
  /** ALLOCATION, and nothing else: when it looks, on the calendar of every automation and in the rule's time zone. The interval of the expression is then not used. */ readonly schedule?: ScheduleShape;
};
export const GUARDIAN_ID = /^grd_[a-z2-7]{26}$/;
const ACCOUNT_ID = /^acct_[0-9a-f]{32}$/;
const oneOf = <T extends string>(values: readonly T[], value: unknown, code: string): T => (values as readonly unknown[]).includes(value) ? value as T : fail(code);
const whole = (value: unknown, min: number, max: number, code: string): number => Number.isInteger(value) && (value as number) >= min && (value as number) <= max ? value as number : fail(code);
/** One spelling of a wallet, so the same one is never two. */
export const ownerKey = ({ namespace, address }: { readonly namespace: string; readonly address: string }): string => `${namespace}:${namespace === 'eip155' ? address.toLowerCase() : address}`;
function ownerIn(value: unknown): GuardianOwner {
  const { namespace, address } = closed(value, ['namespace', 'address']);
  return namespace === 'eip155' && typeof address === 'string' && /^0x[0-9a-fA-F]{40}$/.test(address) ? { namespace, address: address.toLowerCase() } : namespace === 'solana' && typeof address === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address) ? { namespace, address } : fail('GUARDIAN_SCOPE_INVALID');
}
function scopeOf(value: unknown, type: GuardianType): GuardianScope {
  const kind = (value as Raw | null)?.kind, bad = () => fail('GUARDIAN_SCOPE_INVALID');
  const asset = (item: unknown): string => typeof item === 'string' && ASSET_KEY.test(item) ? item : bad();
  if ((kind === 'PORTFOLIO') !== (type === 'ALLOCATION')) return bad();
  if (kind === 'PORTFOLIO') {
    const raw = closed(value, ['kind', 'wallets', 'target', 'only']), target = targetAllocationOf(raw.target);
    const wallets = Array.isArray(raw.wallets) && raw.wallets.length >= 1 && raw.wallets.length <= GUARDIAN_LIMITS.wallets ? raw.wallets.map(ownerIn) : bad();
    return target && typeof raw.only === 'boolean' && new Set(wallets.map(ownerKey)).size === wallets.length ? { kind, wallets: [...wallets].sort((a, b) => ownerKey(a) < ownerKey(b) ? -1 : 1), target, only: raw.only } : bad();
  }
  if (kind === 'POSITION') {
    const raw = closed(value, ['kind', 'network', 'protocol', 'positionId', 'asset']), deposit = GUARDIAN_TARGET[type] === 'DEPOSIT';
    if (GUARDIAN_TARGET[type] === 'ASSET' || typeof raw.protocol !== 'string' || !PROTOCOL.test(raw.protocol) || typeof raw.positionId !== 'string' || !POSITION_ID.test(raw.positionId) || deposit !== (raw.asset !== null)) return bad();
    return { kind, network: conditionNetwork(raw.network), protocol: raw.protocol, positionId: raw.positionId, asset: deposit ? asset(raw.asset) : null };
  }
  const raw = closed(value, ['kind', 'networks', 'protocols', 'assets']);
  if (kind !== 'WALLET' || !Array.isArray(raw.protocols) || raw.protocols.length > 8 || !raw.protocols.every(item => typeof item === 'string' && PROTOCOL.test(item)) || !Array.isArray(raw.assets) || raw.assets.length > 12) return bad();
  const protocols = [...new Set(raw.protocols as string[])].sort(), assets = [...new Set(raw.assets.map(asset))].sort();
  return GUARDIAN_TARGET[type] === 'ASSET' && protocols.length ? bad() : { kind, networks: networksOf(raw.networks), protocols, assets };
}
function recipeOf(value: unknown, type: GuardianType): GuardianRecipe {
  const kind = oneOf(GUARDIAN_RECIPES[type], (value as Raw | null)?.kind, 'GUARDIAN_RECIPE_INVALID'), bad = () => fail('GUARDIAN_RECIPE_INVALID');
  switch (kind) {
    case 'REPAY': case 'ADD_COLLATERAL': {
      const target = closed(closed(value, ['kind', 'target']).target, ['metric', 'value']), metric = oneOf(['HEALTH_FACTOR', 'LTV'] as const, target.metric, 'GUARDIAN_RECIPE_INVALID'), goal = amountOf(target.value, metric === 'LTV' ? '99' : '100', percent);
      // A health factor of 1 or less is the liquidation itself.
      return metric === 'HEALTH_FACTOR' && compareDecimals(goal, '1') !== 1 ? bad() : { kind, target: { metric, value: goal } };
    }
    case 'WITHDRAW': case 'COLLECT': case 'EXIT': case 'MIGRATE': closed(value, ['kind']); return { kind };
    case 'REBALANCE': {
      const raw = closed(value, ['kind', 'range', 'slippageBps']), range = (raw.range as Raw | null)?.kind === 'PERCENT' ? closed(raw.range, ['kind', 'percent']) : closed(raw.range, ['kind']);
      if (range.kind !== 'KEEP_WIDTH' && range.kind !== 'PERCENT') return bad();
      return { kind, range: range.kind === 'PERCENT' ? { kind: 'PERCENT', percent: amountOf(range.percent, '90', 2) } : { kind: 'KEEP_WIDTH' }, slippageBps: whole(raw.slippageBps, 1, 300, 'GUARDIAN_RECIPE_INVALID') };
    }
    case 'CONVERT': {
      const raw = closed(value, ['kind', 'to', 'slippageBps']), to = raw.to;
      if (!to || typeof to !== 'object' || Array.isArray(to)) return bad();
      const entries = Object.entries(to as Record<string, unknown>);
      if (!entries.length || entries.length > 5 || !entries.every(([network, key]) => conditionNetwork(network) === network && typeof key === 'string' && ASSET_KEY.test(key) && key.startsWith(`${network}:`))) return bad();
      return { kind, to: Object.fromEntries(entries.sort(([a], [b]) => a < b ? -1 : 1)) as Readonly<Record<string, string>>, slippageBps: whole(raw.slippageBps, 1, 300, 'GUARDIAN_RECIPE_INVALID') };
    }
    case 'COLLECT_BRIDGE': return { kind, to: oneOf(COLLECT_DESTINATIONS, closed(value, ['kind', 'to']).to, 'GUARDIAN_RECIPE_INVALID') };
    case 'ALLOCATE': return { kind, slippageBps: whole(closed(value, ['kind', 'slippageBps']).slippageBps, 1, 300, 'GUARDIAN_RECIPE_INVALID') };
    case 'SUPPLY': { const { keep } = closed(value, ['kind', 'keep']); return { kind, keep: keep === '0' ? '0' : amountOf(keep, '1000000000000000000000000', 18) }; }
  }
}
/** Whether this names one asset the way a scope and a snapshot do (`<network>:<address | mint | native>`). */
export const isAssetKey = (value: unknown): value is string => typeof value === 'string' && ASSET_KEY.test(value);
/** A recipe asked for directly, without a Guardian around it: closed like a stored one, or null. */
export function readGuardianRecipe(value: unknown): GuardianRecipe | null {
  const type = WATCHED_TYPES.find(item => (GUARDIAN_RECIPES[item] as readonly unknown[]).includes((value as Raw | null)?.kind));
  try { return type ? recipeOf(value, type) : null; } catch { return null; }
}
/** One position named directly, by the same closed walk as a stored scope, or null. */
export function readPositionScope(value: unknown): Extract<GuardianScope, { kind: 'POSITION' }> | null {
  try { const raw = closed(value, ['network', 'protocol', 'positionId', 'asset']), scope = scopeOf({ kind: 'POSITION', ...raw }, raw.asset === null ? 'LENDING' : 'YIELD'); return scope.kind === 'POSITION' ? scope : null; } catch { return null; }
}
/** The one question of an ALLOCATION: whether the drift passed what its owner accepts. */
const asksDrift = ({ root }: GuardianExpression): boolean => root.op === 'IS' && (root.comparison === 'GT' || root.comparison === 'GTE');
/** One time of the calendar of every automation, without a zone of its own: the rule has it. */
function scheduleIn(value: unknown): ScheduleShape {
  const raw = closed(value, ['frequency', 'weekday', 'time'], ['from', 'monthDays', 'weekdays', 'times']) as unknown as ScheduleShape;
  try { assertSchedule({ ...raw, timezone: 'UTC' }); } catch { fail('AUTOMATION_SCHEDULE_INVALID'); }
  return scheduleShape(raw);
}
export type GuardianRead = { readonly ok: true; readonly guardian: Guardian } | { readonly ok: false; readonly code: string };
/** The one reader of a Guardian: of what an owner sends and of every stored row. */
export function readGuardian(value: unknown): GuardianRead {
  try {
    if ((value as Raw | null)?.version !== GUARDIAN_VERSION) fail('GUARDIAN_VERSION_UNSUPPORTED');
    const raw = closed(value, ['version', 'id', 'account', 'type', 'mode', 'scope', 'expression', 'cooldownMinutes', 'recovery', 'recipe'], ['schedule']);
    const type = oneOf(WATCHED_TYPES, raw.type, 'GUARDIAN_INVALID'), mode = oneOf(GUARDIAN_MODES, raw.mode, 'GUARDIAN_INVALID'), read = readGuardianExpression(raw.expression, type);
    if (!read.ok) return read;
    if (typeof raw.id !== 'string' || !GUARDIAN_ID.test(raw.id) || !(raw.account === null || typeof raw.account === 'string' && ACCOUNT_ID.test(raw.account)) || typeof raw.recovery !== 'boolean') return { ok: false, code: 'GUARDIAN_INVALID' };
    if ((mode === 'PREPARE') !== (raw.recipe !== null)) return { ok: false, code: 'GUARDIAN_RECIPE_INVALID' };
    const schedule = type === 'ALLOCATION' ? scheduleIn(raw.schedule) : raw.schedule === undefined ? null : fail('GUARDIAN_INVALID');
    if (type === 'ALLOCATION' && !asksDrift(read.expression)) return { ok: false, code: 'GUARDIAN_CONDITION_INVALID' };
    return { ok: true, guardian: { version: GUARDIAN_VERSION, id: raw.id, account: raw.account, type, mode, scope: scopeOf(raw.scope, type), expression: read.expression,
      cooldownMinutes: whole(raw.cooldownMinutes, 0, GUARDIAN_LIMITS.cooldownMinutes, 'GUARDIAN_INVALID'), recovery: raw.recovery, recipe: raw.recipe === null ? null : recipeOf(raw.recipe, type), ...schedule ? { schedule } : {} } };
  } catch (cause) { return { ok: false, code: cause instanceof Error && /^[A-Z][A-Z0-9_]{2,80}$/.test(cause.message) ? cause.message.replace('AUTOMATION_CONDITION_INVALID', 'GUARDIAN_INVALID') : 'GUARDIAN_INVALID' }; }
}
export const parseGuardian = (value: unknown): Guardian | null => { const read = readGuardian(value); return read.ok ? read.guardian : null; };

// ── Targets ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** What one check found to watch. `label`: figures-free display text ("WETH/USDC", "USDC", "Aave V3"), for its owner only. */
export type GuardianSubject = { readonly key: string; readonly label: string; readonly network: string; readonly protocol: string | null; readonly positionId: string | null; readonly asset: string | null; readonly symbol: string | null;
  /** DEPOSIT: the same position owes a debt, so moving the deposit can lower its health factor or be refused. Absent: it owes none that was read. */ readonly backsDebt?: true };
export const targetKey = (target: { readonly network: string; readonly protocol: string | null; readonly positionId: string | null; readonly asset: string | null }): string =>
  target.positionId === null ? target.asset ?? target.network : `${target.network}|${target.protocol ?? ''}|${target.positionId}${target.asset ? `|${target.asset}` : ''}`;
/** The short mark `trigger_state` and links use for a target: stable, and it says nothing of what it is. */
export function targetMark(key: string): string {
  let hash = 0x811c9dc5;
  for (const char of key) hash = Math.imul(hash ^ char.codePointAt(0)!, 0x01000193) >>> 0;
  return hash.toString(16).padStart(8, '0');
}

/** What a portfolio watched as one is called: it is in several networks, and in no protocol. */
export const PORTFOLIO_TARGET = 'portfolio';

/**
 * What one check read of one wallet. `readings` holds the figure itself for every comparison, a change included: the evaluator takes the first one away from it. A target
 * that a PARTIAL scan does not list was not proved gone. `busy`: this process had no room for the read, so nothing was asked and it is worth asking again soon.
 */
export type GuardianObserved = { readonly scan: 'COMPLETE' | 'PARTIAL' | 'UNAVAILABLE'; readonly code: string | null; readonly busy?: true;
  /** ALLOCATION: the swaps that would bring the portfolio to its target, by wallet and network, from this very read. Its owner's own, for the server that prepares one: never stored, logged or told. */ readonly swaps?: readonly AllocationSwaps[];
  readonly targets: readonly { readonly subject: GuardianSubject; readonly state: 'OPEN' | 'LIQUIDATED'; readonly readings: ReadonlyMap<string, Reading>;
    /** What all of it is worth in USD, when that is known: a free place goes to the largest first. */ readonly worth?: string;
    /** Only the price of its own pool says so, which whoever opened the pool set: it waits behind every one that a feed or a market values. */ readonly pooled?: true;
    /** Followed only when it already is, and otherwise not even counted: dust, tokens nobody verified, or a deposit whose loan was repaid. */ readonly aside?: true;
    /** Nobody can say that it is worth a dollar, so a stranger may have sent it: followed only when it already is, and otherwise counted as not followed. */ readonly unvalued?: true }[] };
/** One workflow of a rebalance: swaps in one wallet on one network, by the assets' keys. `units`: base units of what is sold. `label`: what is swapped into what, by name. */
export type AllocationSwap = { readonly sell: string; readonly buy: string; readonly units: string };
const SWAP_UNITS = /^[1-9][0-9]{0,77}$/;
/** Swaps as a request sends them, on one network: closed, each pair once, and at most the steps of one workflow. Null: anything else. Whether the wallet has them is read when they are built. */
export function allocationSwapsOf(value: unknown, network: string): readonly AllocationSwap[] | null {
  if (!Array.isArray(value) || !value.length || value.length > 8) return null;
  const on = (key: unknown): key is string => isAssetKey(key) && key.startsWith(`${network}:`);
  const swaps = value.map((item: unknown): AllocationSwap | null => { const { sell, buy, units, ...rest } = item && typeof item === 'object' ? item as Record<string, unknown> : {}; return !Object.keys(rest).length && on(sell) && on(buy) && sell !== buy && typeof units === 'string' && SWAP_UNITS.test(units) ? { sell, buy, units } : null; });
  // What one swap buys another never sells: a rebalance has no such pair, and a workflow would spend what is not there yet.
  return swaps.every(item => item !== null) && new Set(swaps.map(({ sell, buy }) => `${sell}|${buy}`)).size === swaps.length && !swaps.some(({ buy }) => swaps.some(({ sell }) => sell === buy)) ? swaps : null;
}
export type AllocationSwaps = { readonly wallet: GuardianOwner; readonly network: string; readonly swaps: readonly AllocationSwap[]; readonly usd: string; readonly label: string };
/** One wallet on one network, as its owner picks it among the workflows of a rebalance. */
export const allocationPlace = ({ wallet, network }: Pick<AllocationSwaps, 'wallet' | 'network'>): string => `${network}|${ownerKey(wallet)}`;
const ALLOCATION_PLACE = /^[a-z][a-z-]{1,30}\|(?:eip155:0x[0-9a-f]{40}|solana:[1-9A-HJ-NP-Za-km-z]{32,44})$/;
export const isAllocationPlace = (value: unknown): value is string => typeof value === 'string' && ALLOCATION_PLACE.test(value);
/** Reads everything one Guardian watches in its rule's own wallet, once, for one instant. It never throws and never picks the targets it likes: all of the scope, in a stable order. */
export interface GuardianObserver {
  /** `known`: the marks of the targets it already follows. What a target is worth only decides whether to take it on, so nothing is asked for that about one of them. */
  readonly observe: (input: { readonly owner: { readonly namespace: string; readonly address: string }; readonly guardian: Guardian; readonly now: Date; readonly known?: ReadonlySet<string> }) => Promise<GuardianObserved>;
  /** The metrics this deployment can read now; the others are refused at creation. */ readonly metrics: () => ReadonlySet<GuardianMetric>;
}

// ── Views: what an owner's screen, chat, Telegram and MCP are built from ─────────────────────────────────────────────────────────────────
/** OPEN: there. CLOSED: a whole read no longer lists it. LIQUIDATED: the protocol says so. UNREAD: it could not be read now. */
export type GuardianTargetState = 'OPEN' | 'CLOSED' | 'LIQUIDATED' | 'UNREAD';
export type GuardianReadingView = { readonly id: string; readonly metric: GuardianMetric; readonly truth: Truth; readonly value: string | null; readonly code: string | null; readonly observedAt: string | null;
  readonly source: string | null; /** Of a change: what the figure was at the first check. */ readonly from?: string | null };
export type GuardianTargetView = GuardianSubject & { readonly state: GuardianTargetState; readonly truth: Truth; /** The owner was told, and it is not over. */ readonly alerted: boolean; readonly readings: readonly GuardianReadingView[];
  /** CLOSED, of a Guardian that rebalances: the check that first did not find it. It stays in the report while the second half of a rebalance can follow. */ readonly closedAt?: string };
export type GuardianReportView = { readonly asOf: string; /** Whether everything in the scope was read. */ readonly scan: 'COMPLETE' | 'PARTIAL' | 'UNAVAILABLE'; readonly code: string | null; readonly targets: readonly GuardianTargetView[];
  /** Beyond what one Guardian follows, or of a value nobody can state (`unvalued`). */ readonly untracked: number };
/** Why a Guardian asks for its owner: a condition holds, a workflow can be prepared, what it watched is gone, it cannot read, or it lost its wallet. */
export type GuardianAttention = 'PREPARE' | 'ALERT' | 'CLOSED' | 'UNREAD' | 'REVOKED';
export type GuardianView = Omit<Guardian, 'version' | 'account'> & { readonly text: Readonly<Record<'EN' | 'PT', string>>; readonly report: GuardianReportView | null; readonly attention: GuardianAttention | null;
  /** COLLECT_BRIDGE only: when its latest alert was made (ISO), while what was collected for it can still be sent. */ readonly toldAt?: string;
  /** It covers wallets this caller did not prove (`portfolio-shown.ts`): the scope names only the ones they did, and what it found is not here. It is no copy to edit from. */ readonly hidden?: true };
/** The recorded steps that say nothing of what a check found: what the owner did to it, that it ended, and that its wallet left the account. */
export const GUARDIAN_LIFECYCLE = ['AUTOMATION_EDITED', 'AUTOMATION_PAUSED', 'AUTOMATION_RESUMED', 'AUTOMATION_EXPIRED', 'GUARDIAN_WALLET_REVOKED'] as const;
/** What an owner sends: everything but the identity the server gives. */
export type GuardianDraft = Omit<Guardian, 'version' | 'id' | 'account'> & { readonly name: string };
/** The Guardian block of an automation input (`definition.ts`): the web server gives the id, so several wallets can share it, and the automation service the rest. */
export type GuardianInput = Omit<Guardian, 'version' | 'account'>;

// ── Words ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
type Words = readonly [en: string, pt: string];
const METRIC_WORDS: Readonly<Record<GuardianMetric, Words>> = Object.freeze({ HEALTH_FACTOR: ['health factor', 'fator de saúde'], LTV: ['loan-to-value', 'LTV'], LIQUIDATION_DISTANCE: ['distance to liquidation', 'distância até a liquidação'],
  COLLATERAL_USD: ['collateral', 'garantia'], DEBT_USD: ['debt', 'dívida'], BORROW_APY: ['borrow rate', 'taxa do empréstimo'], SUPPLY_APY: ['supply APY', 'APY do depósito'], CLAIMABLE_USD: ['rewards to claim', 'recompensas a resgatar'],
  MARKET_LIQUIDITY_USD: ['available liquidity', 'liquidez disponível'], IN_RANGE: ['price range', 'faixa de preço'], RANGE_DISTANCE: ['distance to the range edge', 'distância até a borda da faixa'], POSITION_USD: ['position value', 'valor da posição'],
  POOL_APY: ['pool fee rate', 'taxa de rendimento da pool'], IMPERMANENT_LOSS: ['impermanent loss', 'perda impermanente'], POOL_TVL_USD: ['pool TVL', 'TVL da pool'], FEES_USD: ['fees to collect', 'taxas a coletar'], FEES_EARNED_USD: ['total of fees collected in FloFi and still to collect', 'total de taxas coletadas no FloFi e a coletar'], PEG_DEVIATION: ['distance from its peg', 'distância da paridade'], EXPOSURE_USD: ['amount held', 'quantia que você tem'],
  MARKET_APY: ['APY', 'APY'], MARKET_APY_BASE: ['APY without rewards', 'APY sem recompensas'], MARKET_APY_REWARD: ['rewards APY', 'APY de recompensas'], MARKET_TVL_USD: ['market TVL', 'TVL do mercado'],
  BETTER_APY: ['extra APY elsewhere', 'APY a mais em outro mercado'], AVAILABLE_BALANCE: ['available balance', 'saldo disponível'], AVAILABLE_USD: ['available balance', 'saldo disponível'], BEST_APY: ['highest APY available', 'maior APY disponível'], ALLOCATION_DRIFT: ['largest difference from the target', 'maior diferença do alvo'] });
export const guardianMetricText = (metric: GuardianMetric, language: Language): string => METRIC_WORDS[metric][language === 'PT' ? 1 : 0];
export const GUARDIAN_TYPE_WORDS: Readonly<Record<GuardianType, Words>> = Object.freeze({ LENDING: ['Loan Guardian', 'Guardian de empréstimo'], LIQUIDITY: ['Pool Guardian', 'Guardian de liquidez'], STABLECOIN: ['Stablecoin Guardian', 'Guardian de stablecoin'],
  YIELD: ['Yield Guardian', 'Guardian de rendimento'], IDLE: ['Idle balance Guardian', 'Guardian de saldo parado'], REWARDS: ['Rewards Guardian', 'Guardian de recompensas'], ALLOCATION: ['Allocation Guardian', 'Guardian de alocação'] });
export const guardianTypeText = (type: GuardianType, language: Language): string => GUARDIAN_TYPE_WORDS[type][language === 'PT' ? 1 : 0];
/** What was read, in its unit and cut for reading. Its owner's own figure: never for a model or a chat without consent. */
export const guardianValueText = (metric: GuardianMetric, value: string, symbol: string | null, language: Language): string => inUnit(guardianMetricUnit(metric), guardianMetricUnit(metric) === 'ASSET' ? value : readable(value), symbol ?? '', language);
/** One comparison as a clause: "health factor is below 1.5", "borrow rate rose by more than 2 percentage points". */
export function guardianPredicateText(p: GuardianPredicate, language: Language, symbol: string | null = null): string {
  const name = guardianMetricText(p.metric, language), change = p.change ? RULES[p.metric].change! : null;
  if (p.metric === 'IN_RANGE') return p.comparison === 'LT' ? say(language, 'price is out of range', 'preço está fora da faixa') : say(language, 'price is in range', 'preço está dentro da faixa');
  if (p.metric === 'BETTER_APY' && !p.value.startsWith('-') && (p.comparison === 'GT' || p.comparison === 'GTE')) {
    const amount = inUnit('POINTS', p.value, '', language);
    return p.comparison === 'GTE' ? say(language, `another market pays at least ${amount} more`, `outro mercado paga pelo menos ${amount} a mais`) : say(language, `another market pays more than ${amount} more`, `outro mercado paga mais de ${amount} a mais`);
  }
  if (change) {
    const down = p.value.startsWith('-'), away = down ? p.comparison === 'LT' || p.comparison === 'LTE' : p.comparison === 'GT' || p.comparison === 'GTE', amount = inUnit(change, away ? p.value.replace('-', '') : p.value, '', language);
    if (!away) return say(language, `the change of the ${name} ${compared(p.comparison, amount, language)}`, `a variação de ${name} ${compared(p.comparison, amount, language)}`);
    const least = p.comparison === 'LTE' || p.comparison === 'GTE';
    return say(language, `${name} ${down ? 'fell' : 'rose'} by ${least ? 'at least' : 'more than'} ${amount}`, `${name} ${down ? 'caiu' : 'subiu'} ${least ? 'pelo menos' : 'mais de'} ${amount}`);
  }
  return `${name} ${compared(p.comparison, inUnit(RULES[p.metric].unit, p.value, symbol ?? '', language), language)}`;
}
/** The whole condition as one clause without "if", exact. `symbol`: of an amount of the asset itself. Null leaves it out: the name of what a wallet holds is not part of what its owner asked. */
export const guardianText = (expression: GuardianExpression, language: Language, symbol: string | null = null, timezone?: string): string =>
  treeText(expression, language, p => guardianPredicateText(p, language, symbol), timezone).replace(/ {2,}/g, ' ').trim();
/** "50% BTC, 30% ETH, 20% SOL": the target its owner chose. */
export const allocationWords = (target: TargetAllocation, language: Language): string => target.map(({ coin, token, bps }) => `${String(bps / 100).replace('.', language === 'PT' ? ',' : '.')}% ${coin ?? token.symbol ?? `${token.mint.slice(0, 4)}…${token.mint.slice(-4)}`}`).join(', ');
/** Where it looks, without a figure: "Aave V3 on Base", "all your wallet", "USDC on Base". */
export function guardianScopeText(guardian: Pick<Guardian, 'type' | 'scope'>, language: Language): string {
  const { scope } = guardian;
  if (scope.kind === 'PORTFOLIO') return allocationWords(scope.target, language);
  if (scope.kind === 'POSITION') return say(language, `${scope.protocol} on ${networkName(scope.network)}`, `${scope.protocol} na ${networkName(scope.network)}`);
  const where = [...scope.protocols, ...scope.networks.map(networkName)].join(', ');
  return where || (GUARDIAN_TARGET[guardian.type] === 'ASSET' ? say(language, 'Whole wallet', 'Carteira inteira') : say(language, 'All positions', 'Todas as posições'));
}

// ── Starting points ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * What a Guardian starts from when its owner named no number. FloFi's own starting points, not advice: every surface shows them as editable values before anything
 * is created. `aave`: the whole scope is Aave, which is the only protocol with a health factor.
 */
export function guardianPreset(type: GuardianType, options: { readonly aave?: boolean } = {}): { readonly expression: GuardianExpression; readonly cooldownMinutes: number; readonly recovery: boolean } {
  const is = (metric: GuardianMetric, comparison: Comparison, value: string, more: Partial<GuardianPredicate> = {}): GuardianPredicate => ({ op: 'IS', id: 'c1', metric, comparison, value, ...more });
  const tree = (root: GuardianExpression['root'], checkEveryMinutes: number, cooldownMinutes: number, recovery: boolean) => ({ expression: { version: 1 as const, root, checkEveryMinutes }, cooldownMinutes, recovery });
  const held = (minutes: number, node: GuardianExpression['root']): GuardianExpression['root'] => ({ op: 'SUSTAINED', id: 's1', minutes, node });
  const here: MarketChoice = { networks: [], minTvlUsd: null };
  switch (type) {
    case 'LENDING': return tree(options.aave ? is('HEALTH_FACTOR', 'LT', '1.5') : is('LIQUIDATION_DISTANCE', 'LT', '20'), 15, 360, true);
    case 'LIQUIDITY': return tree(is('IN_RANGE', 'LT', '1'), 15, 360, true);
    case 'STABLECOIN': return tree(held(10, is('PEG_DEVIATION', 'GT', '0.5')), 5, 360, true);
    case 'YIELD': return tree(held(1_440, is('BETTER_APY', 'GTE', '2', { market: here })), 60, 1_440, false);
    case 'IDLE': return tree(held(60, { op: 'AND', id: 'a1', nodes: [is('AVAILABLE_USD', 'GT', '500'), { ...is('BEST_APY', 'GT', '3', { market: here }), id: 'c2' }] }), 60, 1_440, false);
    case 'REWARDS': return tree(is('FEES_USD', 'GT', '20'), 60, 1_440, false);
    // Its interval is its schedule, and its number is always its owner's: this is only what a form would start from.
    case 'ALLOCATION': return tree(is('ALLOCATION_DRIFT', 'GT', '5'), 1_440, 1_440, false);
  }
}
