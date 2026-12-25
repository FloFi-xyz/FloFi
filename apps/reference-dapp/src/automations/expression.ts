// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (C01-C03): a versioned condition expression, evaluated by FloFi and never by a model. A rule that carries one stores it
 * in `definition.expression` and keeps `definition.condition` null: rules saved before it keep their exact shape and meaning.
 *
 * Three-valued (Kleene): AND is FALSE when any part is FALSE, otherwise UNKNOWN when any part is UNKNOWN; OR is TRUE when any part is TRUE, otherwise
 * UNKNOWN when any part is UNKNOWN; NOT UNKNOWN is UNKNOWN. A missing, stale, failed or unparsable reading is UNKNOWN. UNKNOWN changes no trigger state,
 * creates no proposal and authorizes nothing.
 */
import { aaveReserveProfile, solanaLendingMarketById } from '@defi-workflow-engine/action-registry';
import { isSolanaPublicKey } from '@defi-workflow-engine/workflow-contracts';
import { networkIdentity } from '../domain/network-registry.ts';
import { onchainTokenIdentity } from '../domain/onchain-market.ts';
import { issuerAsset } from '../domain/price-assets.ts';
import { SERIES_DAYS, type SeriesMetric } from '../domain/price-series.ts';
import type { Language } from '../i18n/language.ts';
import { canonicalDecimal, compareDecimals, fractionDigits, PERCENT_THRESHOLD_SCALE, PRICE_SCALE, TOKEN_PRICE_SCALE } from './decimal.ts';
import { addDays, isoWeekday, localToInstant, validTime, zonedParts } from './schedule.ts';
import { MARKET_NETWORKS, marketTokenKey, OBSERVED_ASSETS, tokenLabel, type MarketToken, type ObservedAsset } from './trigger.ts';

export const EXPRESSION_VERSION = 1 as const;
export const EXPRESSION_LIMITS = Object.freeze({ predicates: 8, nodes: 16, depth: 4, sustainedMinutes: 10_080 });
export type Truth = 'TRUE' | 'FALSE' | 'UNKNOWN';
export type Comparison = 'LT' | 'LTE' | 'GT' | 'GTE';
export type PriceSubject = { readonly asset: ObservedAsset | 'USDC' | 'USDT' } | { readonly asset: 'TOKEN'; readonly token: MarketToken };
/** A yield market by its exact id (`domain/yield-market.ts`), or the best executable market for one exact asset. */
export type YieldSubject = { readonly kind: 'MARKET'; readonly id: string; /** Shown beside a provider's opaque id, never identity: display text of the source, bounded. */ readonly label?: string }
  | { readonly kind: 'BEST_EXECUTABLE'; readonly asset: string; readonly networks: readonly string[]; /** Excluded so a comparison never finds itself. */ readonly except: string | null };
export type MarketSubject = Extract<YieldSubject, { kind: 'MARKET' }>;
/** An asset the rule's own wallet holds, by network and address (`null`: the native asset). */
export type HoldingSubject = { readonly network: string; readonly address: string | null; readonly symbol: string; readonly decimals: number };
export type PositionSubject = { readonly protocol: string; readonly network: string; readonly positionId: string | null };
/** Every predicate names its metric, its unit (fixed by the metric) and one threshold: the person's own number, as an exact decimal string. */
export type Predicate = { readonly op: 'IS'; readonly id: string; readonly comparison: Comparison; readonly value: string } & (
  /** USD. */ | { readonly metric: 'PRICE'; readonly subject: PriceSubject }
  /** Signed percent from `reference` (USD). */ | { readonly metric: 'PRICE_CHANGE'; readonly subject: PriceSubject; readonly reference: string }
  /** Percent of `right`'s price: (left − right) / right. */ | { readonly metric: 'PRICE_DIFFERENCE'; readonly subject: PriceSubject; readonly right: PriceSubject }
  /** From daily closes over `days` (`domain/price-series.ts`). PRICE_RETURN: signed percent. The volatilities: percent a year. */ | { readonly metric: 'PRICE_RETURN' | 'VOLATILITY' | 'EWMA_VOLATILITY'; readonly subject: PriceSubject; readonly days: number }
  /** How many times `right`'s move the asset moves. */ | { readonly metric: 'BETA'; readonly subject: PriceSubject; readonly right: PriceSubject; readonly days: number }
  /** Absolute percent away from 1 USD. */ | { readonly metric: 'PEG_DEVIATION'; readonly subject: { readonly asset: 'USDC' | 'USDT' } }
  /** Percent APY. */ | { readonly metric: 'APY' | 'APY_BASE' | 'APY_REWARD'; readonly subject: YieldSubject }
  /** Percentage points: left − right. */ | { readonly metric: 'APY_DIFFERENCE'; readonly subject: YieldSubject; readonly right: YieldSubject }
  /** USD. */ | { readonly metric: 'TVL'; readonly subject: MarketSubject }
  /** Signed percent over `days`. */ | { readonly metric: 'TVL_CHANGE'; readonly subject: MarketSubject; readonly days: number }
  /** Whole units of the asset, in the wallet and not in a position. */ | { readonly metric: 'BALANCE'; readonly subject: HoldingSubject }
  /** USD. */ | { readonly metric: 'BALANCE_USD'; readonly subject: HoldingSubject }
  /** The same issuer's asset on every network of the wallet, each balance once: whole units, or USD. */ | { readonly metric: 'TOTAL_BALANCE' | 'TOTAL_BALANCE_USD'; readonly subject: HoldingSubject }
  /** Percent of the wallet's priced gross assets. */ | { readonly metric: 'ASSET_ALLOCATION'; readonly subject: HoldingSubject }
  | { readonly metric: 'NETWORK_ALLOCATION'; readonly subject: { readonly network: string } }
  /** USD. */ | { readonly metric: 'IDLE_USD' | 'DEFI_USD' | 'DEBT_USD' | 'NET_USD'; readonly subject: { readonly wallet: 'OWNER' } }
  /** Aave's own ratio. */ | { readonly metric: 'HEALTH_FACTOR'; readonly subject: PositionSubject }
  /** Percent. */ | { readonly metric: 'LTV' | 'LIQUIDATION_DISTANCE' | 'POSITION_APY'; readonly subject: PositionSubject }
  /** USD. */ | { readonly metric: 'POSITION_USD' | 'COLLECTABLE_FEES_USD'; readonly subject: PositionSubject }
  /** 1 in range, 0 out of range: `LT 1` reads "out of range". */ | { readonly metric: 'IN_RANGE'; readonly subject: PositionSubject });
export type Metric = Predicate['metric'];
/**
 * True while the evaluation instant falls inside the window, in the rule's own time zone. It has no reading and is never UNKNOWN. `from` is included and `to`
 * is not; `to` may be "24:00" (midnight at the end of the day). A window whose `to` is not after `from` ends the next day and belongs to the day it starts.
 */
export type TimeWindow = { readonly op: 'DURING'; readonly id: string; readonly weekdays: readonly number[]; readonly from: string; readonly to: string };
/** A comparison as the tree sees it, whatever it measures: the grammar, the evaluation and the clocks below are the same for a rule's predicates and for a Guardian's (`guardian.ts`). */
export type Leaf = { readonly op: 'IS'; readonly id: string; readonly comparison: Comparison; readonly value: string };
export type TreeNode<L extends Leaf> = L | TimeWindow
  | { readonly op: 'AND' | 'OR'; readonly id: string; readonly nodes: readonly TreeNode<L>[] }
  | { readonly op: 'NOT'; readonly id: string; readonly node: TreeNode<L> }
  /** TRUE once `node` was TRUE at every check for `minutes`. A gap longer than two checks restarts the clock: downtime is not proof. */
  | { readonly op: 'SUSTAINED'; readonly id: string; readonly minutes: number; readonly node: TreeNode<L> };
export type Tree<L extends Leaf> = { readonly version: typeof EXPRESSION_VERSION; readonly root: TreeNode<L>; readonly checkEveryMinutes: number };
export type ConditionNode = TreeNode<Predicate>;
export type Expression = Tree<Predicate>;

/** One metric read for one evaluation: an exact decimal in the metric's unit, or the closed code that says why it is unknown. */
export type Reading = { readonly ok: true; readonly value: string; readonly observedAt: string; readonly source: string; readonly evidence: 'PUBLIC_READ_ONLY' | 'MOCKED';
    /**
     * The figure was read and has no upper limit now, for this closed reason (a health factor without any debt): it is above every threshold. `value` is then only a
     * placeholder above what a threshold may be, and is never kept or shown. A negative placeholder is the opposite: below every threshold (there is no offer to compare with).
     */ readonly unbounded?: string }
  | { readonly ok: false; readonly code: string };
/** `gap`: the clock was restarted because FloFi missed checks, not because the condition was seen false. Until it completes, the node is UNKNOWN. */
export type SustainClock = { readonly since: number; readonly seen: number; readonly gap?: true; /** It was already true when this rule was first read: how long it had held before is not known. */ readonly fresh?: true };
/** The clocks of one rule, by node id. Another `version` (a pause, an edit, a rebind) makes them worthless: nothing was watched under this version yet. */
export type SustainState = { readonly version: number; readonly nodes: Readonly<Record<string, SustainClock>>;
  /** Sustained nodes this version has neither timed nor seen false yet, in a rule that already decided something: once true, they are unknown until they complete. */
  readonly unproven?: readonly string[];
  /** The same in a rule that has decided nothing yet: once true, each starts a `fresh` clock. */ readonly fresh?: readonly string[] };
/** Reads every predicate of one rule once, for one instant. It never throws: a failure is a Reading with its code. Keyed by predicate id. */
export interface ConditionObserver {
  readonly observe: (input: { readonly owner: { readonly namespace: string; readonly address: string }; readonly predicates: readonly Predicate[]; readonly now: Date }) => Promise<ReadonlyMap<string, Reading>>;
  /** The metrics this deployment can read now; the others are shown as unavailable and refused at creation. */ readonly metrics: () => ReadonlySet<Metric>;
}
export type ExpressionEvidence = { readonly kind: 'EXPRESSION'; readonly version: typeof EXPRESSION_VERSION; readonly truth: Truth; readonly asOf: string;
  readonly leaves: readonly { readonly id: string; readonly truth: Truth; readonly value: string | null; readonly code: string | null; readonly observedAt: string | null; readonly source: string | null;
    /** What was measured (absent for a time window): evidence outlives an edit, so it says its own unit and whether it is private. */ readonly metric?: Metric }[] };

// ── What each metric is ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** USD, PERCENT (5 = 5%), POINTS (percentage points), ASSET (whole units of the subject's asset), RATIO, STATE (1 yes, 0 no). */
export type MetricUnit = 'USD' | 'PERCENT' | 'POINTS' | 'ASSET' | 'RATIO' | 'STATE';
/**
 * `private`: read from the owner's own wallet. Its value is shown to the owner only: never in a notification, a tool result or any text a model may read.
 * `above` / `floor` / `ceiling` / `max` bound the threshold: greater than `above`; at least `floor` and at most `ceiling`, the values the metric itself cannot
 * pass (a comparison that is always or never true is refused); at most `max`.
 */
export type MetricRule = { readonly unit: MetricUnit; readonly private: boolean; readonly digits: number; readonly above?: string; readonly floor?: string; readonly ceiling?: string; readonly max: string };
const USD_MAX = '1000000000000000', RATE_MAX = '100000', percent = PERCENT_THRESHOLD_SCALE;
const RULES: Readonly<Record<Metric, MetricRule>> = Object.freeze({
  PRICE: { unit: 'USD', private: false, digits: PRICE_SCALE, above: '0', max: '1000000000000' },
  PRICE_CHANGE: { unit: 'PERCENT', private: false, digits: percent, above: '-100', max: RATE_MAX },
  PRICE_DIFFERENCE: { unit: 'PERCENT', private: false, digits: percent, above: '-100', max: '1000000000000' },
  PRICE_RETURN: { unit: 'PERCENT', private: false, digits: percent, above: '-100', max: RATE_MAX },
  VOLATILITY: { unit: 'PERCENT', private: false, digits: percent, floor: '0', max: RATE_MAX },
  EWMA_VOLATILITY: { unit: 'PERCENT', private: false, digits: percent, floor: '0', max: RATE_MAX },
  BETA: { unit: 'RATIO', private: false, digits: percent, above: '-1000', max: '1000' },
  PEG_DEVIATION: { unit: 'PERCENT', private: false, digits: percent, above: '0', max: '1000' },
  APY: { unit: 'PERCENT', private: false, digits: percent, floor: '-100', max: RATE_MAX },
  APY_BASE: { unit: 'PERCENT', private: false, digits: percent, floor: '-100', max: RATE_MAX },
  APY_REWARD: { unit: 'PERCENT', private: false, digits: percent, floor: '-100', max: RATE_MAX },
  APY_DIFFERENCE: { unit: 'POINTS', private: false, digits: percent, above: '-100000', max: RATE_MAX },
  TVL: { unit: 'USD', private: false, digits: 2, above: '0', max: USD_MAX },
  TVL_CHANGE: { unit: 'PERCENT', private: false, digits: percent, above: '-100', max: RATE_MAX },
  BALANCE: { unit: 'ASSET', private: true, digits: 18, floor: '0', max: '1000000000000000000000000' },
  BALANCE_USD: { unit: 'USD', private: true, digits: 2, floor: '0', max: USD_MAX },
  TOTAL_BALANCE: { unit: 'ASSET', private: true, digits: 18, floor: '0', max: '1000000000000000000000000' },
  TOTAL_BALANCE_USD: { unit: 'USD', private: true, digits: 2, floor: '0', max: USD_MAX },
  ASSET_ALLOCATION: { unit: 'PERCENT', private: true, digits: percent, floor: '0', ceiling: '100', max: '100' },
  NETWORK_ALLOCATION: { unit: 'PERCENT', private: true, digits: percent, floor: '0', ceiling: '100', max: '100' },
  IDLE_USD: { unit: 'USD', private: true, digits: 2, floor: '0', max: USD_MAX },
  DEFI_USD: { unit: 'USD', private: true, digits: 2, floor: '0', max: USD_MAX },
  DEBT_USD: { unit: 'USD', private: true, digits: 2, floor: '0', max: USD_MAX },
  NET_USD: { unit: 'USD', private: true, digits: 2, above: `-${USD_MAX}`, max: USD_MAX },
  HEALTH_FACTOR: { unit: 'RATIO', private: true, digits: percent, above: '0', max: '1000' },
  LTV: { unit: 'PERCENT', private: true, digits: percent, floor: '0', max: '1000' },
  LIQUIDATION_DISTANCE: { unit: 'PERCENT', private: true, digits: percent, above: '-1000', ceiling: '100', max: '100' },
  POSITION_APY: { unit: 'PERCENT', private: true, digits: percent, floor: '-100', max: RATE_MAX },
  POSITION_USD: { unit: 'USD', private: true, digits: 2, floor: '0', max: USD_MAX },
  COLLECTABLE_FEES_USD: { unit: 'USD', private: true, digits: 2, floor: '0', max: USD_MAX },
  IN_RANGE: { unit: 'STATE', private: true, digits: 0, max: '1' },
});
export const METRICS: readonly Metric[] = Object.freeze(Object.keys(RULES) as Metric[]);
export const metricUnit = (metric: Metric): MetricUnit => RULES[metric].unit;
/** Whether a metric is a figure of the owner's own money (balances, holdings, positions): shown to the owner by FloFi, never to a model. */
export const privateMetric = (metric: Metric): boolean => RULES[metric].private;
/** Short names for pickers and tables (catalog keys, `i18n/pt-automation-conditions.ts`). */
export const METRIC_LABEL: Readonly<Record<Metric, string>> = Object.freeze({ PRICE: 'Asset price', PRICE_CHANGE: 'Price change from a reference', PRICE_DIFFERENCE: 'Price difference between two assets',
  PRICE_RETURN: 'Price change over days', VOLATILITY: 'Volatility over days', EWMA_VOLATILITY: 'Volatility over days, recent days count more (EWMA)', BETA: 'Beta against another asset',
  TOTAL_BALANCE: 'Balance across networks', TOTAL_BALANCE_USD: 'Value of a balance across networks', PEG_DEVIATION: 'Distance from $1', APY: 'Market APY', APY_BASE: 'Base APY, without rewards', APY_REWARD: 'Rewards APY', APY_DIFFERENCE: 'APY difference between two markets', TVL: 'Market TVL',
  TVL_CHANGE: 'TVL change', BALANCE: 'Wallet balance', BALANCE_USD: 'Value of a wallet balance', ASSET_ALLOCATION: 'Share of an asset', NETWORK_ALLOCATION: 'Share of a network',
  IDLE_USD: 'Value outside positions', DEFI_USD: 'Value in DeFi positions', DEBT_USD: 'Total debt', NET_USD: 'Net value', HEALTH_FACTOR: 'Position health factor', LTV: 'Loan-to-value',
  LIQUIDATION_DISTANCE: 'Distance to liquidation', POSITION_APY: 'Position APY', POSITION_USD: 'Position value', COLLECTABLE_FEES_USD: 'Fees to collect', IN_RANGE: 'Position in its price range' });

// ── Reading an expression: one closed walk for the owner's input and for a stored row ────────────────────────────────────────────────────
/** The mainnet networks a wallet or a market condition may name. */
const CONDITION_NETWORKS: readonly string[] = MARKET_NETWORKS;
export const COMPARISONS: readonly Comparison[] = ['LT', 'LTE', 'GT', 'GTE'];
const ID = /^[A-Za-z][A-Za-z0-9_-]{0,15}$/;
/** Display text (a symbol, a market label): no control, bidirectional or invisible character. */
const HIDDEN: readonly (readonly [number, number])[] = [[0, 0x1f], [0x7f, 0x9f], [0x200b, 0x200f], [0x202a, 0x202e], [0x2060, 0x2069], [0xfeff, 0xfeff]];
export const display = (value: unknown, max: number): value is string => typeof value === 'string' && value.length >= 1 && value.length <= max && value.trim() === value && value.isWellFormed()
  && ![...value].some(char => HIDDEN.some(([from, to]) => char.codePointAt(0)! >= from && char.codePointAt(0)! <= to));
/** A position as a portfolio snapshot names it (`SnapshotRow.positionId`): its chain, protocol and own id. */
const POSITION_ID = /^[A-Za-z0-9][A-Za-z0-9 :._/-]{0,159}$/, PROTOCOL = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$/, EXACT_ASSET = /^[A-Za-z][A-Za-z0-9.]{0,15}$/;
const fail = (code: string): never => { throw new Error(code); };
const invalid = () => fail('AUTOMATION_CONDITION_INVALID');
export type Raw = Readonly<Record<string, unknown>>;
/** A plain object with exactly `keys` (and nothing but `optional` besides them). */
export function closed(value: unknown, keys: readonly string[], optional: readonly string[] = []): Raw {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  const own = Object.keys(value);
  return keys.every(key => own.includes(key)) && own.every(key => keys.includes(key) || optional.includes(key)) ? value as Raw : invalid();
}
export const conditionNetwork = (value: unknown): string => typeof value === 'string' && CONDITION_NETWORKS.includes(value) ? value : fail('CONDITION_SUBJECT_INVALID');
/** CG-008: a token reference as stored: a real Solana public key or normalized ERC-20 address, its display symbol trimmed (or null). Null when it is not one. */
export function canonicalMarketToken(token: MarketToken): MarketToken | null {
  const identity = onchainTokenIdentity(networkIdentity(token.network)?.chain ?? '', token.mint);
  if (!identity || (token.network === 'solana' && !isSolanaPublicKey(token.mint))) return null;
  return { network: token.network, mint: identity.address, decimals: token.decimals, symbol: token.symbol === null ? null : token.symbol.trim() || null };
}
const decimalsOf = (value: unknown): number => Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 255 ? value as number : fail('AUTOMATION_TOKEN_INVALID');
function priceSubject(value: unknown): PriceSubject {
  const asset = (value as Raw | null)?.asset;
  if (asset !== 'TOKEN') { closed(value, ['asset']); return [...OBSERVED_ASSETS, 'USDC', 'USDT'].includes(asset as string) ? { asset: asset as ObservedAsset } : fail('CONDITION_SUBJECT_INVALID'); }
  const token = closed(closed(value, ['asset', 'token']).token, ['network', 'mint', 'decimals', 'symbol']);
  if (!(MARKET_NETWORKS as readonly unknown[]).includes(token.network) || typeof token.mint !== 'string' || !(token.symbol === null || display(token.symbol, 20))) fail('AUTOMATION_TOKEN_INVALID');
  const canonical = canonicalMarketToken({ network: token.network as MarketToken['network'], mint: token.mint as string, decimals: decimalsOf(token.decimals), symbol: token.symbol as string | null });
  return { asset: 'TOKEN', token: canonical ?? fail('AUTOMATION_TOKEN_INVALID') };
}
export const priceSubjectKey = (subject: PriceSubject | { readonly asset: 'EUR' | 'BRL' }): string => subject.asset === 'TOKEN' ? marketTokenKey(subject.token) : subject.asset;
/**
 * The canonical form of a yield market id (`domain/yield-market.ts`), or null: `aave-v3:<network>:<asset address, lowercase>` for a reserve FloFi registers,
 * `solana-lending:<registered market id>`, `defillama:<pool uuid, lowercase>`. A market nobody can ever read is refused here, not at every check.
 */
export function canonicalMarketId(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 120) return null;
  const aave = /^aave-v3:([a-z-]+):(0x[0-9a-fA-F]{40})$/.exec(value);
  if (aave) return aaveReserve(aave[1]!, aave[2]!) ? `aave-v3:${aave[1]}:${aave[2]!.toLowerCase()}` : null;
  const solana = /^solana-lending:([a-z0-9][a-z0-9-]{0,63})$/.exec(value);
  // A Jupiter Lend Borrow vault takes collateral for a loan: it is no yield market, and nothing reads a rate for it.
  if (solana) { const found = solanaLendingMarketById(solana[1]!); return found && found.market.product !== 'JUPITER_VAULT' ? value : null; }
  return /^defillama:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value) ? value.toLowerCase() : null;
}
function aaveReserve(network: string, address: string) {
  const chain = CONDITION_NETWORKS.includes(network) ? networkIdentity(network)?.chain : undefined;
  try { return chain ? aaveReserveProfile(chain, address) : null; } catch { return null; }
}
function marketSubject(value: unknown): MarketSubject {
  const raw = closed(value, ['kind', 'id'], ['label']), id = canonicalMarketId(raw.id);
  if (raw.kind !== 'MARKET' || !id || !(raw.label === undefined || display(raw.label, 40))) return fail('CONDITION_SUBJECT_INVALID');
  return { kind: 'MARKET', id, ...raw.label !== undefined ? { label: raw.label as string } : {} };
}
function yieldSubject(value: unknown): YieldSubject {
  if ((value as Raw | null)?.kind !== 'BEST_EXECUTABLE') return marketSubject(value);
  const raw = closed(value, ['kind', 'asset', 'networks', 'except']), networks = raw.networks, except = raw.except === null ? null : canonicalMarketId(raw.except);
  if (typeof raw.asset !== 'string' || !EXACT_ASSET.test(raw.asset) || !Array.isArray(networks) || networks.length > CONDITION_NETWORKS.length || new Set(networks).size !== networks.length
    || (raw.except !== null && !except)) return fail('CONDITION_SUBJECT_INVALID');
  return { kind: 'BEST_EXECUTABLE', asset: raw.asset, networks: networks.map(conditionNetwork).sort(), except };
}
export const yieldSubjectKey = (subject: YieldSubject): string => subject.kind === 'MARKET' ? subject.id : `best:${subject.asset}:${subject.networks.join(',')}:${subject.except ?? ''}`;
/** The native asset of a condition network: SOL on Solana, ether on every EVM network FloFi registers (`network-registry.ts` states the ones that carry their own metadata). */
export function nativeAsset(network: string): { readonly symbol: string; readonly decimals: number } {
  const own = networkIdentity(network)?.evm?.nativeCurrency;
  return network === 'solana' ? { symbol: 'SOL', decimals: 9 } : { symbol: own?.symbol ?? 'ETH', decimals: own?.decimals ?? 18 };
}
function holdingSubject(value: unknown): HoldingSubject {
  const raw = closed(value, ['network', 'address', 'symbol', 'decimals']), network = conditionNetwork(raw.network), decimals = decimalsOf(raw.decimals);
  if (!display(raw.symbol, 20)) return fail('CONDITION_SUBJECT_INVALID');
  // The network has one native asset, and its symbol is all a person sees of it (a token shows its address): another name would describe an asset that is not read.
  if (raw.address === null) { const native = nativeAsset(network); return raw.symbol === native.symbol && decimals === native.decimals ? { network, address: null, ...native } : fail('CONDITION_SUBJECT_INVALID'); }
  const token = typeof raw.address === 'string' ? canonicalMarketToken({ network: network as MarketToken['network'], mint: raw.address, decimals, symbol: null }) : null;
  return { network, address: token?.mint ?? fail('AUTOMATION_TOKEN_INVALID'), symbol: raw.symbol, decimals };
}
/** The identity a portfolio snapshot gives an asset (`domain/portfolio-snapshot.ts` SnapshotAsset.key). */
export const holdingKey = (subject: Pick<HoldingSubject, 'network' | 'address'>): string => `${subject.network}:${subject.address ?? 'native'}`;
function positionSubject(value: unknown): PositionSubject {
  const raw = closed(value, ['protocol', 'network', 'positionId']);
  if (typeof raw.protocol !== 'string' || !PROTOCOL.test(raw.protocol) || !(raw.positionId === null || typeof raw.positionId === 'string' && POSITION_ID.test(raw.positionId)))
    return fail('CONDITION_SUBJECT_INVALID');
  return { protocol: raw.protocol, network: conditionNetwork(raw.network), positionId: raw.positionId as string | null };
}
const positive = (value: unknown, digits: number, max = '1000000000000'): string => {
  const text = canonicalDecimal(value);
  return text !== null && compareDecimals(text, '0') === 1 && compareDecimals(text, max) !== 1 && fractionDigits(text)! <= digits ? text : fail('CONDITION_THRESHOLD_INVALID');
};
/** The person's own number in its canonical spelling, inside what the metric can reach. A comparison that would be always true or never true is refused. */
export function thresholdOf(rule: MetricRule, comparison: Comparison, raw: unknown, digits: number): string {
  const value = typeof raw === 'string' && raw.length <= 48 ? canonicalDecimal(raw) : null, refuse = () => fail('CONDITION_THRESHOLD_INVALID');
  if (value === null || fractionDigits(value)! > digits || compareDecimals(value, rule.max) === 1) return refuse();
  // A state is one question: 1 it is so, below 1 it is not.
  if (rule.unit === 'STATE') return value === '1' && (comparison === 'LT' || comparison === 'GTE') ? value : refuse();
  if (rule.above !== undefined && compareDecimals(value, rule.above) !== 1) return refuse();
  const floor = rule.floor === undefined ? 1 : compareDecimals(value, rule.floor)!, ceiling = rule.ceiling === undefined ? -1 : compareDecimals(value, rule.ceiling)!;
  if (floor < 0 || (floor === 0 && (comparison === 'LT' || comparison === 'GTE')) || ceiling > 0 || (ceiling === 0 && (comparison === 'GT' || comparison === 'LTE'))) return refuse();
  return value;
}
const EXTRA: Readonly<Partial<Record<Metric, readonly ('reference' | 'right' | 'days')[]>>> = { PRICE_CHANGE: ['reference'], PRICE_DIFFERENCE: ['right'], APY_DIFFERENCE: ['right'], TVL_CHANGE: ['days'],
  PRICE_RETURN: ['days'], VOLATILITY: ['days'], EWMA_VOLATILITY: ['days'], BETA: ['right', 'days'] };
/** Whether a metric is about two things: what is compared, and what it is compared with (`right`). */
export const comparesTwo = (metric: Metric): boolean => EXTRA[metric]?.includes('right') === true;
/** The days a metric is measured over, at least and at most, or null for one that is of a moment. */
export const daysOf = (metric: Metric): { readonly min: number; readonly max: number } | null => !EXTRA[metric]?.includes('days') ? null : metric === 'TVL_CHANGE' ? { min: 1, max: 365 }
  : { min: metric === 'BETA' ? SERIES_DAYS.beta : SERIES_DAYS.min, max: SERIES_DAYS.max };
/** Whether a figure comes from daily closes. */
export const seriesMetric = (metric: Metric): metric is SeriesMetric => metric === 'PRICE_RETURN' || metric === 'VOLATILITY' || metric === 'EWMA_VOLATILITY' || metric === 'BETA';
const priceDigits = (subject: PriceSubject) => subject.asset === 'TOKEN' ? TOKEN_PRICE_SCALE : PRICE_SCALE;
function predicateOf(value: unknown): Predicate {
  const metric = (value as Raw).metric as Metric;
  if (typeof metric !== 'string' || !Object.hasOwn(RULES, metric)) return fail('CONDITION_METRIC_UNKNOWN');
  const extra = EXTRA[metric], raw = closed(value, ['op', 'id', 'metric', 'comparison', 'value', 'subject', ...extra ?? []]);
  const comparison = COMPARISONS.includes(raw.comparison as Comparison) ? raw.comparison as Comparison : invalid();
  const base = { op: 'IS' as const, id: raw.id as string, comparison }, at = (digits = RULES[metric].digits) => thresholdOf(RULES[metric], comparison, raw.value, digits);
  const overDays = (): number => { const limits = daysOf(metric)!, { days } = raw; return Number.isInteger(days) && (days as number) >= limits.min && (days as number) <= limits.max ? days as number : fail('CONDITION_DAYS_INVALID'); };
  switch (metric) {
    case 'PRICE': { const subject = priceSubject(raw.subject); return { ...base, metric, subject, value: at(priceDigits(subject)) }; }
    case 'PRICE_CHANGE': { const subject = priceSubject(raw.subject); return { ...base, metric, subject, reference: positive(raw.reference, priceDigits(subject)), value: at() }; }
    case 'PRICE_DIFFERENCE': {
      const subject = priceSubject(raw.subject), right = priceSubject(raw.right);
      return priceSubjectKey(subject) === priceSubjectKey(right) ? fail('CONDITION_SUBJECT_INVALID') : { ...base, metric, subject, right, value: at() };
    }
    case 'PRICE_RETURN': case 'VOLATILITY': case 'EWMA_VOLATILITY': return { ...base, metric, subject: priceSubject(raw.subject), days: overDays(), value: at() };
    case 'BETA': {
      const subject = priceSubject(raw.subject), right = priceSubject(raw.right);
      return priceSubjectKey(subject) === priceSubjectKey(right) ? fail('CONDITION_SUBJECT_INVALID') : { ...base, metric, subject, right, days: overDays(), value: at() };
    }
    case 'PEG_DEVIATION': {
      const { asset } = closed(raw.subject, ['asset']);
      return asset === 'USDC' || asset === 'USDT' ? { ...base, metric, subject: { asset }, value: at() } : fail('CONDITION_SUBJECT_INVALID');
    }
    case 'APY': case 'APY_BASE': case 'APY_REWARD': return { ...base, metric, subject: yieldSubject(raw.subject), value: at() };
    case 'APY_DIFFERENCE': {
      const subject = yieldSubject(raw.subject), right = yieldSubject(raw.right);
      return yieldSubjectKey(subject) === yieldSubjectKey(right) ? fail('CONDITION_SUBJECT_INVALID') : { ...base, metric, subject, right, value: at() };
    }
    case 'TVL': return { ...base, metric, subject: marketSubject(raw.subject), value: at() };
    case 'TVL_CHANGE': {
      const days = raw.days;
      return Number.isInteger(days) && (days as number) >= 1 && (days as number) <= 365 ? { ...base, metric, subject: marketSubject(raw.subject), days: days as number, value: at() } : invalid();
    }
    case 'BALANCE': { const subject = holdingSubject(raw.subject); return { ...base, metric, subject, value: at(Math.min(subject.decimals, 18)) }; }
    case 'TOTAL_BALANCE': case 'TOTAL_BALANCE_USD': {
      const subject = holdingSubject(raw.subject);
      // One that is a single network's own, or in a wallet of one network, has no total: its balance is the figure.
      return subject.network === 'solana' || issuerAsset(subject.network, subject.address) === null ? fail('CONDITION_ASSET_ONE_NETWORK') : { ...base, metric, subject, value: at(metric === 'TOTAL_BALANCE' ? Math.min(subject.decimals, 18) : 2) };
    }
    case 'BALANCE_USD': case 'ASSET_ALLOCATION': return { ...base, metric, subject: holdingSubject(raw.subject), value: at() };
    case 'NETWORK_ALLOCATION': return { ...base, metric, subject: { network: conditionNetwork(closed(raw.subject, ['network']).network) }, value: at() };
    case 'IDLE_USD': case 'DEFI_USD': case 'DEBT_USD': case 'NET_USD':
      return closed(raw.subject, ['wallet']).wallet === 'OWNER' ? { ...base, metric, subject: { wallet: 'OWNER' }, value: at() } : fail('CONDITION_SUBJECT_INVALID');
    case 'HEALTH_FACTOR': case 'LTV': case 'LIQUIDATION_DISTANCE': case 'POSITION_APY': case 'POSITION_USD': case 'COLLECTABLE_FEES_USD': case 'IN_RANGE':
      return { ...base, metric, subject: positionSubject(raw.subject), value: at() };
  }
}
function windowOf(value: unknown): TimeWindow {
  const raw = closed(value, ['op', 'id', 'weekdays', 'from', 'to']), days = raw.weekdays;
  if (!Array.isArray(days) || !days.length || days.length > 7 || new Set(days).size !== days.length || !days.every(day => Number.isInteger(day) && day >= 1 && day <= 7)
    || !validTime(raw.from) || !(raw.to === '24:00' || validTime(raw.to)) || raw.from === raw.to) return fail('CONDITION_WINDOW_INVALID');
  return { op: 'DURING', id: raw.id as string, weekdays: [...days as number[]].sort((a, b) => a - b), from: raw.from, to: raw.to as string };
}
export type TreeRead<L extends Leaf> = { readonly ok: true; readonly expression: Tree<L> } | { readonly ok: false; readonly code: string };
/** Expression → its canonical form (exact keys, canonical references and decimals), or the closed code of the first problem. */
export const readExpression = (value: unknown): TreeRead<Predicate> => readTree(value, predicateOf);
/** The same walk for any kind of comparison: `leaf` reads one closed `IS` node, or throws its code. */
export function readTree<L extends Leaf>(value: unknown, leaf: (node: Raw) => L): TreeRead<L> {
  try {
    const raw = closed(value, ['version', 'root', 'checkEveryMinutes']), every = raw.checkEveryMinutes;
    if (raw.version !== EXPRESSION_VERSION) fail('CONDITION_VERSION_UNSUPPORTED');
    if (!Number.isInteger(every) || (every as number) < 5 || (every as number) > 1_440) invalid();
    const ids = new Set<string>();
    let predicates = 0;
    const walk = (item: unknown, depth: number): TreeNode<L> => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return invalid();
      const node = item as Raw, { op, id } = node;
      if (typeof id !== 'string' || !ID.test(id) || ids.has(id)) return invalid();
      ids.add(id);
      if (ids.size > EXPRESSION_LIMITS.nodes || depth > EXPRESSION_LIMITS.depth) return fail('CONDITION_TOO_COMPLEX');
      switch (op) {
        case 'IS': return ++predicates > EXPRESSION_LIMITS.predicates ? fail('CONDITION_TOO_COMPLEX') : leaf(node);
        case 'DURING': return windowOf(node);
        case 'AND': case 'OR': {
          const { nodes } = closed(node, ['op', 'id', 'nodes']);
          return Array.isArray(nodes) && nodes.length >= 2 ? { op, id, nodes: nodes.map(child => walk(child, depth + 1)) } : invalid();
        }
        case 'NOT': return { op, id, node: walk(closed(node, ['op', 'id', 'node']).node, depth + 1) };
        case 'SUSTAINED': {
          const { minutes, node: child } = closed(node, ['op', 'id', 'minutes', 'node']);
          // It is sampled at each check, so a shorter time than the check interval could not be observed; one inside another says nothing more.
          if (!Number.isInteger(minutes) || (minutes as number) < (every as number) || (minutes as number) > EXPRESSION_LIMITS.sustainedMinutes || (child as Raw | null)?.op === 'SUSTAINED')
            return fail('CONDITION_SUSTAINED_INVALID');
          return { op, id, minutes: minutes as number, node: walk(child, depth + 1) };
        }
        default: return invalid();
      }
    };
    const root = walk(raw.root, 1);
    // A time window alone is a schedule, not a condition.
    if (!predicates) invalid();
    return { ok: true, expression: { version: EXPRESSION_VERSION, root, checkEveryMinutes: every as number } };
  } catch (cause) {
    return { ok: false, code: cause instanceof Error && /^[A-Z][A-Z0-9_]{2,80}$/.test(cause.message) ? cause.message : 'AUTOMATION_CONDITION_INVALID' };
  }
}
/** The canonical expression, or null. Used on input AND on every read of a stored row: a row this version cannot read is never evaluated. */
export function parseExpression(value: unknown): Expression | null { const read = readExpression(value); return read.ok ? read.expression : null; }
/** Every node, in reading order (a parent before its children). */
export function nodesOf<L extends Leaf>(root: TreeNode<L>): readonly TreeNode<L>[] {
  return [root, ...root.op === 'AND' || root.op === 'OR' ? root.nodes.flatMap(node => nodesOf(node)) : root.op === 'NOT' || root.op === 'SUSTAINED' ? nodesOf(root.node) : []];
}
/** Every predicate, in reading order. */
export const leavesOf = <L extends Leaf>(root: TreeNode<L>): readonly L[] => nodesOf(root).filter((node): node is L => node.op === 'IS');
export const predicatesOf = (root: ConditionNode): readonly Predicate[] => leavesOf(root);
type SustainedNode<L extends Leaf> = { readonly op: 'SUSTAINED'; readonly id: string; readonly minutes: number; readonly node: TreeNode<L> };
const sustainedOf = <L extends Leaf>(root: TreeNode<L>): readonly SustainedNode<L>[] => nodesOf(root).filter(node => node.op === 'SUSTAINED') as readonly unknown[] as readonly SustainedNode<L>[];

// ── Evaluation ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const both = (truths: readonly Truth[]): Truth => truths.includes('FALSE') ? 'FALSE' : truths.includes('UNKNOWN') ? 'UNKNOWN' : 'TRUE';
const negated = (truth: Truth): Truth => truth === 'TRUE' ? 'FALSE' : truth === 'FALSE' ? 'TRUE' : 'UNKNOWN';
const truthOf = (value: boolean): Truth => value ? 'TRUE' : 'FALSE';
const HOLDS: Readonly<Record<Comparison, (order: -1 | 0 | 1) => boolean>> = { LT: o => o < 0, LTE: o => o <= 0, GT: o => o > 0, GTE: o => o >= 0 };
/** The truth of one predicate for its reading: a missing, failed or unreadable one is UNKNOWN. */
export function predicateTruth(predicate: Leaf, reading: Reading | undefined): Truth {
  const order = !reading?.ok ? null : reading.unbounded !== undefined ? reading.value.startsWith('-') ? -1 : 1 : reading.value.length <= 64 ? compareDecimals(reading.value, predicate.value) : null;
  return order === null ? 'UNKNOWN' : truthOf(HOLDS[predicate.comparison](order));
}
const DAY_MINUTES = 1_440;
const minuteOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
/** Whether an instant is inside a window, on the zone's own clock. */
export function insideWindow(window: TimeWindow, now: number, timezone: string): boolean {
  const local = zonedParts(now, timezone), at = local.hour * 60 + local.minute, from = minuteOf(window.from), to = minuteOf(window.to), today = isoWeekday(local);
  if (to > from) return window.weekdays.includes(today) && at >= from && at < to;
  return window.weekdays.includes(today) && at >= from || window.weekdays.includes(today === 1 ? 7 : today - 1) && at < to;
}
/** How far ahead a window has to meet a check: four weeks, so an interval that does not divide a day has moved through its times. */
const WINDOW_HORIZON_DAYS = 28;
/**
 * Whether every time window of an expression meets a check at all. Checks run at the multiples of the interval on the UTC clock (`nextPriceCheck`), wherever the
 * window is: one shorter than the interval can fall between two checks every day, and would be FALSE for ever without anybody noticing. `offsetMinutes`: how far
 * the checks are from that clock's multiples (a Guardian's, `walletOffset`).
 */
export function windowsReachable<L extends Leaf>(expression: Tree<L>, timezone: string, now: number, offsetMinutes = 0): boolean {
  const step = expression.checkEveryMinutes * 60_000, phase = (offsetMinutes % expression.checkEveryMinutes) * 60_000, today = zonedParts(now, timezone);
  return nodesOf(expression.root).every(node => node.op !== 'DURING' || Array.from({ length: WINDOW_HORIZON_DAYS + 1 }, (_, i) => addDays(today, i)).some(day => {
    if (!node.weekdays.includes(isoWeekday(day))) return false;
    const at = (time: string, on = day) => time === '24:00' ? localToInstant(addDays(on, 1), 0, 0, timezone) : localToInstant(on, Number(time.slice(0, 2)), Number(time.slice(3)), timezone);
    const from = at(node.from), to = at(node.to, minuteOf(node.to) > minuteOf(node.from) ? day : addDays(day, 1));
    return Math.ceil((from - phase) / step) * step + phase < to;
  }));
}
/** The longest silence a sustained condition survives: two checks, plus the time a due check may wait for the worker's own one-minute sweep and queue. */
export const SUSTAIN_GRACE_MS = 2 * 60_000;
export const sustainGapMs = (checkEveryMinutes: number): number => Math.min(2 * checkEveryMinutes, 2 * DAY_MINUTES) * 60_000 + SUSTAIN_GRACE_MS;
/**
 * A check as its place on the interval's grid: the sweep and the queue delay each one by up to SUSTAIN_GRACE_MS, and by a different amount each time. Counted between
 * raw instants, "for one day" checked once a day would need a third day whenever a check ran a few seconds earlier in its minute than the first one. A check that is
 * not on the grid (the first one after a creation, or a late worker's) keeps its own instant.
 */
const onGrid = (at: number, checkEveryMinutes: number): number => { const late = at % (checkEveryMinutes * 60_000); return late <= SUSTAIN_GRACE_MS ? at - late : at; };
export type ExpressionEvaluation = { readonly truth: Truth; /** Every node by id. */ readonly nodes: Readonly<Record<string, Truth>>; readonly clocks: Readonly<Record<string, SustainClock>>;
  /** The sustained nodes nobody timed or saw false yet (`SustainState.unproven`, `SustainState.fresh`). */ readonly unproven: readonly string[]; readonly fresh: readonly string[] };
/**
 * One deterministic evaluation, from readings and clocks alone: no I/O, no model. Every node is evaluated (nothing is skipped), so a sustained clock inside a
 * branch that does not matter now still counts.
 *
 * A sustained node whose inner condition is TRUE but not yet for long enough is FALSE, except when its clock was restarted by missed checks: then nobody knows
 * whether it held, and it is UNKNOWN until the time completes. Otherwise a worker that was down for an hour would turn "still true" into a new crossing.
 * `unproven`: the sustained nodes without a clock that were not seen false either (`true`: all of them, because the caller has nothing of this rule version). Such a
 * node stays so through every check that cannot read it: only a value proves that it is false, or starts its clock.
 * `fresh`: the same for a rule that is read for the first time (or `true`, for all, when there are no clocks). Its time counts from now, so it is not sustained yet, and that is enough to wait
 * for it. It is not enough to say "it has not held for two hours": under a NOT it is UNKNOWN until the time completes or a check sees it false.
 */
export function evaluateExpression<L extends Leaf>(expression: Tree<L>, readings: ReadonlyMap<string, Reading>,
  context: { readonly now: number; readonly timezone: string; readonly clocks?: Readonly<Record<string, SustainClock>> | null; readonly unproven?: boolean | readonly string[]; readonly fresh?: readonly string[];
    /** `now` is already the instant the check was due, and so is every clock: nothing is moved onto the interval's grid (a Guardian's checks are not on it, `guardian-evaluator.ts`). */ readonly scheduled?: true }): ExpressionEvaluation {
  const nodes: Record<string, Truth> = {}, clocks: Record<string, SustainClock> = {}, unproven: string[] = [], fresh: string[] = [], { now } = context, every = expression.checkEveryMinutes, maxGap = sustainGapMs(every);
  const placed = (at: number) => context.scheduled ? at : onGrid(at, every);
  const listed = (ids: boolean | readonly string[] | undefined, id: string) => ids === true || Array.isArray(ids) && ids.includes(id);
  const walk = (node: TreeNode<L>, denied = false): Truth => nodes[node.id] = ((): Truth => {
    switch (node.op) {
      case 'IS': return predicateTruth(node, readings.get(node.id));
      case 'DURING': return truthOf(insideWindow(node, now, context.timezone));
      case 'AND': return both(node.nodes.map(child => walk(child, denied)));
      // De Morgan holds in Kleene logic, so OR is AND's own table read through NOT: one table, one place to be wrong.
      case 'OR': return negated(both(node.nodes.map(child => negated(walk(child, denied)))));
      case 'NOT': return negated(walk(node.node, !denied));
      case 'SUSTAINED': {
        const inner = walk(node.node, denied), held = context.clocks && Object.hasOwn(context.clocks, node.id) ? context.clocks[node.id]! : null;
        const doubtful = held === null && listed(context.unproven, node.id), first = held === null && !doubtful && listed(context.fresh ?? !context.clocks, node.id);
        if (inner === 'FALSE') return 'FALSE';
        // An unknown check neither counts nor clears: the clock waits, and expires by itself when the silence is too long. Without a clock, the doubt waits instead.
        if (inner === 'UNKNOWN') { if (held) clocks[node.id] = held; else if (doubtful) unproven.push(node.id); else if (first) fresh.push(node.id); return 'UNKNOWN'; }
        const live = held !== null && Math.abs(now - held.seen) <= maxGap;
        const clock: SustainClock = live ? { ...held, seen: Math.max(now, held.seen) } : { since: now, seen: now, ...held || doubtful ? { gap: true as const } : first ? { fresh: true as const } : {} };
        clocks[node.id] = clock;
        return placed(now) - placed(clock.since) >= node.minutes * 60_000 ? 'TRUE' : clock.gap || clock.fresh && denied ? 'UNKNOWN' : 'FALSE';
      }
    }
  })();
  const truth = walk(expression.root);
  return { truth, nodes, clocks, unproven, fresh };
}
/** What an evaluation leaves in `trigger_state` for the next one of the same rule version. */
export const sustainState = (version: number, { clocks, unproven, fresh }: ExpressionEvaluation): SustainState => ({ version, nodes: clocks, ...unproven.length ? { unproven } : {}, ...fresh.length ? { fresh } : {} });
const idsOf = (stored: unknown): readonly string[] => Array.isArray(stored) ? stored.filter((id): id is string => typeof id === 'string') : [];
/** The nodes `version` still holds as unproven; `none` when this version left no state at all. */
export const sustainedUnproven = (state: unknown, version: number, none: boolean | readonly string[]): boolean | readonly string[] =>
  sustainedClocks(state, version) === null ? none : idsOf((state as Partial<SustainState>).unproven);
/** The nodes `version` has not read a value of yet, or undefined when it left no state: then all of them. */
export const sustainedFresh = (state: unknown, version: number): readonly string[] | undefined => sustainedClocks(state, version) === null ? undefined : idsOf((state as Partial<SustainState>).fresh);
/**
 * The sustained nodes whose time was complete when an earlier version was read last. After a pause or an edit nobody saw them false, so completing the time again is no new crossing: the rule
 * waits for one, as a price already met does.
 */
export function sustainedBefore<L extends Leaf>(state: unknown, expression: Tree<L>): readonly string[] {
  const version = (state as Partial<SustainState> | null | undefined)?.version, clocks = typeof version === 'number' ? sustainedClocks(state, version) : null, every = expression.checkEveryMinutes;
  return sustainedOf(expression.root).filter(node => clocks && Object.hasOwn(clocks, node.id) && onGrid(clocks[node.id]!.seen, every) - onGrid(clocks[node.id]!.since, every) >= node.minutes * 60_000).map(node => node.id);
}
/** The stored clocks of `version`, or null when there are none this version may use (another version, or a malformed row). */
export function sustainedClocks(state: unknown, version: number): Readonly<Record<string, SustainClock>> | null {
  const stored = state as Partial<SustainState> | null | undefined;
  if (!stored || typeof stored !== 'object' || stored.version !== version || !stored.nodes || typeof stored.nodes !== 'object') return null;
  const instant = (value: unknown) => Number.isSafeInteger(value) && (value as number) > 0;
  return Object.fromEntries(Object.entries(stored.nodes).filter(([, clock]) => clock && instant(clock.since) && instant(clock.seen) && clock.since <= clock.seen)
    .map(([id, clock]) => [id, { since: clock.since, seen: clock.seen, ...clock.gap === true ? { gap: true as const } : {}, ...clock.fresh === true ? { fresh: true as const } : {} }]));
}
/** How long each sustained node has held at its last checks, for the owner's view. */
export const sustainedProgress = <L extends Leaf>(expression: Tree<L>, clocks: Readonly<Record<string, SustainClock>> | null) => sustainedOf(expression.root).map(node => {
  const clock = clocks && Object.hasOwn(clocks, node.id) ? clocks[node.id]! : null;
  return { id: node.id, minutes: node.minutes, since: clock ? new Date(clock.since).toISOString() : null, seen: clock ? new Date(clock.seen).toISOString() : null };
});
export const hasSustained = <L extends Leaf>(expression: Tree<L>): boolean => sustainedOf(expression.root).length > 0;
const CODE = /^[A-Z][A-Z0-9_]{2,60}$/, SOURCE = /^[A-Z][A-Z0-9_+]{1,40}$/;
/**
 * What was read and what it made true, for the rule's history and its occurrence: every predicate and time window in reading order (a window has no value).
 * The largest one fits the 4096 bytes migration 0010 allows (`expression.test.ts`).
 */
export function expressionEvidence(expression: Expression, evaluation: ExpressionEvaluation, readings: ReadonlyMap<string, Reading>, now: Date): ExpressionEvidence {
  return { kind: 'EXPRESSION', version: EXPRESSION_VERSION, truth: evaluation.truth, asOf: now.toISOString(),
    leaves: nodesOf(expression.root).filter(node => node.op === 'IS' || node.op === 'DURING').map(node => {
      const reading = node.op === 'IS' ? readings.get(node.id) ?? { ok: false as const, code: 'READING_MISSING' } : null, truth = evaluation.nodes[node.id]!;
      if (!reading) return { id: node.id, truth, value: null, code: null, observedAt: null, source: null };
      const metric = (node as Predicate).metric;
      if (!reading.ok) return { id: node.id, metric, truth, value: null, code: CODE.test(reading.code) ? reading.code : 'READING_FAILED', observedAt: null, source: null };
      const at = Date.parse(reading.observedAt), usable = truth !== 'UNKNOWN', limitless = reading.unbounded === undefined ? null : CODE.test(reading.unbounded) ? reading.unbounded : 'READING_UNBOUNDED';
      return { id: node.id, metric, truth, value: usable && !limitless ? canonicalDecimal(reading.value) : null, code: limitless ?? (usable ? null : 'READING_INVALID'), observedAt: Number.isNaN(at) ? null : new Date(at).toISOString(),
        source: SOURCE.test(reading.source) ? reading.source : null };
    }) };
}
/** Stored evidence as this version reads it, or null for any other shape (a price observation, a watch report). */
export function evidenceOf(value: unknown): ExpressionEvidence | null {
  const raw = value as Partial<ExpressionEvidence> | null;
  return raw && typeof raw === 'object' && raw.kind === 'EXPRESSION' && raw.version === EXPRESSION_VERSION && Array.isArray(raw.leaves) ? raw as ExpressionEvidence : null;
}
/** The evidence as its owner sees it (`views.ts` ConditionReportView). A leaf whose metric this version does not know is treated as private. */
export function conditionReport(evidence: ExpressionEvidence, sustained?: ReturnType<typeof sustainedProgress>) {
  return { truth: evidence.truth, asOf: evidence.asOf, leaves: evidence.leaves.map(leaf => {
    const metric = leaf.metric !== undefined && Object.hasOwn(RULES, leaf.metric) ? leaf.metric : null;
    return { id: leaf.id, metric, truth: leaf.truth, value: leaf.value, code: leaf.code, observedAt: leaf.observedAt, source: leaf.source, private: metric ? privateMetric(metric) : leaf.value !== null };
  }), ...sustained?.length ? { sustained } : {} };
}
type Report = { readonly truth: Truth; readonly asOf: string; readonly leaves: readonly ReturnType<typeof conditionReport>['leaves'][number][] };
/** The one reason a private comparison without a value has outside its owner's screen: why it has none (no such position, an empty wallet) already describes the wallet. */
export const WALLET_NOT_READ = 'WALLET_NOT_READ';
/**
 * The same report without the owner's own figures: what a notification, a tool or a text a model may read is given. Whether a private comparison holds is left out too,
 * because beside its threshold it bounds the figure, and so is the truth of the whole condition as soon as one of its comparisons is private: with the public ones
 * beside it, it often says which way the private one went.
 */
export const publicReport = (report: Report) => ({ truth: report.leaves.some(leaf => leaf.private) ? null : report.truth, asOf: report.asOf,
  leaves: report.leaves.map(leaf => leaf.private ? { ...leaf, value: null, truth: null, code: leaf.truth === 'UNKNOWN' ? WALLET_NOT_READ : null } : leaf) });
/** Whether a condition compares anything in its owner's wallet. What its checks found (and so what its rule did about it) is then for the owner's screen only. */
export const comparesWallet = (expression: Expression): boolean => predicatesOf(expression.root).some(p => privateMetric(p.metric));

// ── The one wording of a condition (page, chat, Telegram, MCP and notifications) ─────────────────────────────────────────────────────────
export const say = (language: Language, en: string, pt: string) => language === 'PT' ? pt : en;
/** 1234567.5 → "1,234,567.5" (EN) · "1.234.567,5" (PT). Every digit is kept; a negative number uses the minus sign. */
function numberText(value: string, language: Language): string {
  const [whole = '0', fraction] = value.replace('-', '').split('.'), grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, language === 'PT' ? '.' : ',');
  return `${value.startsWith('-') ? '−' : ''}${grouped}${fraction ? `${language === 'PT' ? ',' : '.'}${fraction}` : ''}`;
}
/** Dollars with at least two decimals once there is a fraction. */
const dollars = (value: string, language: Language) => {
  const [whole = '0', fraction] = value.replace('-', '').split('.');
  return `${value.startsWith('-') ? '−' : ''}$${numberText(fraction ? `${whole}.${fraction.padEnd(2, '0')}` : whole, language)}`;
};
const magnitude = (value: string) => value.replace('-', '');
const unitText = (metric: Metric, value: string, symbol: string, language: Language): string => inUnit(metricUnit(metric), value, symbol, language);
/** A figure in its unit, every digit kept. */
export const inUnit = (unit: MetricUnit, value: string, symbol: string, language: Language): string => {
  switch (unit) {
    case 'USD': return dollars(value, language);
    case 'PERCENT': return `${numberText(value, language)}%`;
    case 'POINTS': return `${numberText(value, language)} ${say(language, magnitude(value) === '1' ? 'percentage point' : 'percentage points', magnitude(value) === '1' ? 'ponto percentual' : 'pontos percentuais')}`;
    case 'ASSET': return `${numberText(value, language)} ${symbol}`;
    case 'RATIO': return numberText(value, language);
    case 'STATE': return value === '1' ? say(language, 'in range', 'dentro da faixa') : say(language, 'out of range', 'fora da faixa');
  }
};
/** A value cut for reading: two decimals, or six significant digits when it is smaller than a cent. The exact one is in the evidence. */
export function readable(value: string): string {
  const [whole = '0', fraction = ''] = value.split('.'), zeros = fraction.length - fraction.replace(/^0+/, '').length;
  const digits = magnitude(whole) === '0' && zeros >= 2 && zeros < fraction.length ? zeros + 6 : 2;
  return canonicalDecimal(fraction ? `${whole}.${fraction.slice(0, digits)}` : whole) ?? value;
}
/** What was read for a predicate, in its unit ("$2,950.12", "4.21%", "1.5 USDC"). A private one (`privateMetric`) is for its owner's own screen only. */
export const readingText = (predicate: Predicate, value: string, language: Language): string =>
  unitText(predicate.metric, metricUnit(predicate.metric) === 'ASSET' ? value : readable(value), predicate.metric === 'BALANCE' || predicate.metric === 'TOTAL_BALANCE' ? predicate.subject.symbol : '', language);
export const networkName = (key: string) => networkIdentity(key)?.name ?? key;
const priceName = (subject: PriceSubject) => subject.asset === 'TOKEN' ? tokenLabel(subject.token) : subject.asset;
const short = (text: string) => text.length > 14 ? `${text.slice(0, 6)}…${text.slice(-4)}` : text;
/** A market by its registered name, or by its source and shortened id when only the provider knows it (then with the label it was chosen under). */
export function marketName(subject: MarketSubject, language: Language): string {
  const [source, first = '', address = ''] = subject.id.split(':');
  if (source === 'aave-v3') return `Aave V3 ${aaveReserve(first, address)?.symbol ?? short(address)} ${say(language, 'on', 'na')} ${networkName(first)}`;
  if (source === 'solana-lending') return solanaLendingMarketById(first)?.market.label ?? first;
  return subject.label ? `${subject.label} (DefiLlama ${short(first)})` : say(language, `DefiLlama market ${short(first)}`, `mercado ${short(first)} da DefiLlama`);
}
const yieldName = (subject: YieldSubject, language: Language): string => {
  if (subject.kind === 'MARKET') return marketName(subject, language);
  const where = subject.networks.length ? ` ${say(language, 'on', 'na')} ${subject.networks.map(networkName).join('/')}` : '', except = subject.except ? marketName({ kind: 'MARKET', id: subject.except }, language) : null;
  return say(language, `the highest-APY ${subject.asset} market FloFi can use${where}${except ? ` (other than ${except})` : ''}`, `o mercado de ${subject.asset} com o maior APY que o FloFi pode usar${where}${except ? ` (fora ${except})` : ''}`);
};
/** Portuguese joins "de" with an article: "o APY do mercado de USDC com o maior APY", "o APY de Aave V3 USDC". */
const of = (name: string, language: Language) => language === 'PT' ? name.startsWith('o ') ? `do ${name.slice(2)}` : `de ${name}` : `of ${name}`;
const holdingName = (subject: HoldingSubject, language: Language) =>
  `${subject.address ? tokenLabel({ mint: subject.address, symbol: subject.symbol }) : subject.symbol} ${say(language, 'on', 'na')} ${networkName(subject.network)}`;
const positionName = (subject: PositionSubject, language: Language) => {
  // A whole-account position (Aave) is identified by its protocol alone: only a position with an id of its own shows one.
  const last = subject.positionId?.split(':').at(-1), id = last && last !== subject.protocol ? ` ${short(last)}` : '';
  return say(language, `your ${subject.protocol} position${id} on ${networkName(subject.network)}`, `sua posição${id} em ${subject.protocol} na ${networkName(subject.network)}`);
};
export const compared = (comparison: Comparison, value: string, language: Language) => {
  const [en, pt] = { LT: ['below', 'abaixo de'], LTE: ['at or below', 'igual ou abaixo de'], GT: ['above', 'acima de'], GTE: ['at or above', 'igual ou acima de'] }[comparison] as [string, string];
  return say(language, `is ${en} ${value}`, `está ${pt} ${value}`);
};
/** "at least 5% below X" for a signed change the comparison bounds away from zero; null when only the signed number says it exactly ("above −5%"). */
function distance(comparison: Comparison, value: string, amount: string, language: Language): { readonly text: string; readonly down: boolean } | null {
  const down = value.startsWith('-');
  if (value === '0' || (down ? comparison === 'GT' || comparison === 'GTE' : comparison === 'LT' || comparison === 'LTE')) return null;
  return { down, text: comparison === 'LTE' || comparison === 'GTE' ? say(language, `at least ${amount}`, `pelo menos ${amount}`) : say(language, `more than ${amount}`, `mais de ${amount}`) };
}
/** What a predicate measures, as a noun: "the ETH price", "the APY of Aave V3 USDC on Base". With `readingText`, the line a person reads for one leaf. */
export function subjectText(p: Predicate, language: Language): string {
  const its = (en: string, pt: string, name: string) => say(language, `${en} ${name}`, `${pt} ${name}`);
  switch (p.metric) {
    case 'PRICE': return say(language, `the ${priceName(p.subject)} price`, `o preço de ${priceName(p.subject)}`);
    case 'PRICE_CHANGE': return say(language, `the change of the ${priceName(p.subject)} price from ${dollars(p.reference, language)}`, `a variação do preço de ${priceName(p.subject)} desde ${dollars(p.reference, language)}`);
    case 'PRICE_DIFFERENCE': return say(language, `the difference of the ${priceName(p.subject)} price from the ${priceName(p.right)} price`, `a diferença do preço de ${priceName(p.subject)} para o preço de ${priceName(p.right)}`);
    case 'PRICE_RETURN': return say(language, `the change of the ${priceName(p.subject)} price over ${p.days} days`, `a variação do preço de ${priceName(p.subject)} em ${p.days} dias`);
    case 'VOLATILITY': return say(language, `the volatility of ${priceName(p.subject)} over ${p.days} days, per year,`, `a volatilidade de ${priceName(p.subject)} em ${p.days} dias, ao ano,`);
    case 'EWMA_VOLATILITY': return say(language, `the volatility of ${priceName(p.subject)} over ${p.days} days with recent days counting more (EWMA), per year,`, `a volatilidade de ${priceName(p.subject)} em ${p.days} dias com peso maior nos dias recentes (EWMA), ao ano,`);
    case 'BETA': return say(language, `the beta of ${priceName(p.subject)} against ${priceName(p.right)} over ${p.days} days`, `o beta de ${priceName(p.subject)} em relação a ${priceName(p.right)} em ${p.days} dias`);
    case 'PEG_DEVIATION': return say(language, `the distance of ${p.subject.asset} from $1`, `a distância de ${p.subject.asset} até $1`);
    case 'APY': return its('the APY', 'o APY', of(yieldName(p.subject, language), language));
    case 'APY_BASE': return its('the APY without rewards', 'o APY sem recompensas', of(yieldName(p.subject, language), language));
    case 'APY_REWARD': return its('the rewards APY', 'o APY de recompensas', of(yieldName(p.subject, language), language));
    case 'APY_DIFFERENCE': {
      const left = of(yieldName(p.subject, language), language), right = of(yieldName(p.right, language), language);
      return say(language, `the difference of the APY ${left} from the APY ${right}`, `a diferença do APY ${left} para o APY ${right}`);
    }
    case 'TVL': return its('the TVL of', 'o TVL de', marketName(p.subject, language));
    case 'TVL_CHANGE': return say(language, `the change of the TVL of ${marketName(p.subject, language)} over ${p.days} ${p.days === 1 ? 'day' : 'days'}`,
      `a variação do TVL de ${marketName(p.subject, language)} em ${p.days} ${p.days === 1 ? 'dia' : 'dias'}`);
    case 'BALANCE': return say(language, `your wallet balance of ${holdingName(p.subject, language)}`, `seu saldo na carteira de ${holdingName(p.subject, language)}`);
    case 'BALANCE_USD': return say(language, `the value of your wallet balance of ${holdingName(p.subject, language)}`, `o valor do seu saldo na carteira de ${holdingName(p.subject, language)}`);
    case 'TOTAL_BALANCE': return say(language, `your balance of ${p.subject.symbol} across your wallet’s networks`, `seu saldo de ${p.subject.symbol} somado nas redes da sua carteira`);
    case 'TOTAL_BALANCE_USD': return say(language, `the value of your ${p.subject.symbol} across your wallet’s networks`, `o valor do seu ${p.subject.symbol} somado nas redes da sua carteira`);
    case 'ASSET_ALLOCATION': return say(language, `the share of ${holdingName(p.subject, language)} in your priced assets`, `a parte de ${holdingName(p.subject, language)} nos seus ativos com preço`);
    case 'NETWORK_ALLOCATION': return say(language, `the share of ${networkName(p.subject.network)} in your priced assets`, `a parte da ${networkName(p.subject.network)} nos seus ativos com preço`);
    case 'IDLE_USD': return say(language, 'the value in your wallet outside positions', 'o valor na sua carteira fora de posições');
    case 'DEFI_USD': return say(language, 'the value in your DeFi positions', 'o valor nas suas posições DeFi');
    case 'DEBT_USD': return say(language, 'your total debt', 'sua dívida total');
    case 'NET_USD': return say(language, 'your net value', 'seu valor líquido');
    case 'HEALTH_FACTOR': return its('the health factor of', 'o fator de saúde da', positionName(p.subject, language));
    case 'LTV': return its('the loan-to-value of', 'o LTV da', positionName(p.subject, language));
    case 'LIQUIDATION_DISTANCE': return its('the distance to liquidation of', 'a distância até a liquidação da', positionName(p.subject, language));
    case 'POSITION_APY': return its('the APY of', 'o APY da', positionName(p.subject, language));
    case 'POSITION_USD': return its('the value of', 'o valor da', positionName(p.subject, language));
    case 'COLLECTABLE_FEES_USD': return its('the value of the fees to collect from', 'o valor das taxas a coletar da', positionName(p.subject, language));
    case 'IN_RANGE': return positionName(p.subject, language);
  }
}
/** One comparison as a clause without "if": "the ETH price is below $3,000". */
export function predicateText(p: Predicate, language: Language): string {
  const value = unitText(p.metric, p.value, p.metric === 'BALANCE' || p.metric === 'TOTAL_BALANCE' ? p.subject.symbol : '', language);
  switch (p.metric) {
    case 'PEG_DEVIATION': {
      const [en, pt] = { LT: ['less than', 'a menos de'], LTE: ['at most', 'a no máximo'], GT: ['more than', 'a mais de'], GTE: ['at least', 'a pelo menos'] }[p.comparison] as [string, string];
      return say(language, `${p.subject.asset} is ${en} ${value} away from $1`, `${p.subject.asset} está ${pt} ${value} de $1`);
    }
    case 'IN_RANGE': return `${subjectText(p, language)} ${p.comparison === 'LT' ? say(language, 'is out of its price range', 'está fora da faixa de preço') : say(language, 'is in its price range', 'está dentro da faixa de preço')}`;
    case 'PRICE_CHANGE': case 'PRICE_DIFFERENCE': case 'APY_DIFFERENCE': {
      const step = distance(p.comparison, p.value, unitText(p.metric, magnitude(p.value), '', language), language);
      if (!step) break;
      const [left, right] = p.metric === 'APY_DIFFERENCE' ? [p.subject, p.right].map(side => say(language, 'the APY ', 'o APY ') + of(yieldName(side, language), language))
        : [p.subject, ...p.metric === 'PRICE_DIFFERENCE' ? [p.right] : []].map(side => say(language, `the ${priceName(side)} price`, `o preço de ${priceName(side)}`));
      const from = p.metric === 'PRICE_CHANGE' ? say(language, dollars(p.reference, language), `de ${dollars(p.reference, language)}`) : say(language, right!, `d${right!}`);
      return say(language, `${left} is ${step.text} ${step.down ? 'below' : 'above'} ${from}`, `${left} está ${step.text} ${step.down ? 'abaixo' : 'acima'} ${from}`);
    }
  }
  return `${subjectText(p, language)} ${compared(p.comparison, value, language)}`;
}
const DAY_NAMES: Readonly<Record<Language, readonly string[]>> = { EN: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], PT: ['seg', 'ter', 'qua', 'qui', 'sex', 'sáb', 'dom'] };
/** A day of the week, 1 for Monday, as a condition's own sentence writes it. */
export const dayName = (day: number, language: Language): string => DAY_NAMES[language][day - 1]!;
/** 90 → "90 minutes", 120 → "2 hours", 1440 → "1 day". */
export function durationText(minutes: number, language: Language): string {
  const [n, en, pt] = minutes % DAY_MINUTES === 0 ? [minutes / DAY_MINUTES, 'day', 'dia'] : minutes % 60 === 0 ? [minutes / 60, 'hour', 'hora'] : [minutes, 'minute', 'minuto'];
  return `${n} ${say(language, en, pt)}${n === 1 ? '' : 's'}`;
}
function windowText(window: TimeWindow, language: Language, timezone?: string): string {
  const overnight = minuteOf(window.to) <= minuteOf(window.from), name = (day: number) => DAY_NAMES[language][day - 1]!, zone = timezone ?? say(language, 'the automation’s time zone', 'fuso da automação');
  const days = window.weekdays.length === 7 ? say(language, 'every day', 'todos os dias') : window.weekdays.join() === '1,2,3,4,5' ? `${name(1)}${say(language, ' to ', ' a ')}${name(5)}` : window.weekdays.map(name).join(', ');
  // Whole days say no hours: "only on weekdays" is about the day.
  if (window.from === '00:00' && window.to === '24:00') return say(language, `the day is ${days} (${zone})`, `o dia é ${days} (${zone})`);
  return say(language, `the time is from ${window.from} to ${window.to}${overnight ? ' of the next day' : ''}, ${days} (${zone})`, `o horário está entre ${window.from} e ${window.to}${overnight ? ' do dia seguinte' : ''}, ${days} (${zone})`);
}
/**
 * The whole condition as one clause without "if", exact: a group inside another is always in brackets, "not" always brackets what it denies, and every number
 * keeps all its digits. `timezone` names the zone of its time windows (the rule's own).
 */
export const expressionText = (expression: Expression, language: Language, timezone?: string): string => treeText(expression, language, p => predicateText(p, language), timezone);
export function treeText<L extends Leaf>(expression: Tree<L>, language: Language, leaf: (node: L) => string, timezone?: string): string {
  const text = (node: TreeNode<L>): string => {
    switch (node.op) {
      case 'IS': return leaf(node);
      case 'DURING': return windowText(node, language, timezone);
      case 'AND': case 'OR': return node.nodes.map(child => child.op === 'IS' || child.op === 'NOT' ? text(child) : `(${text(child)})`).join(node.op === 'AND' ? say(language, ' and ', ' e ') : say(language, ' or ', ' ou '));
      case 'NOT': return `${say(language, 'not', 'não')} (${text(node.node)})`;
      case 'SUSTAINED': return `${node.node.op === 'IS' ? text(node.node) : `(${text(node.node)})`} ${say(language, `at every check for ${durationText(node.minutes, language)}`, `em todas as verificações por ${durationText(node.minutes, language)}`)}`;
    }
  };
  return text(expression.root);
}
