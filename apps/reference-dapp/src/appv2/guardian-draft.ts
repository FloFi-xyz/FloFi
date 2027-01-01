// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001 (P10, P11): the draft behind the one Guardian form (`guardian-form.tsx`), for a new Guardian and for a saved one. It holds what the person chose as they
 * chose it and turns it into what the server takes (`GuardianSettings`), or into what is still missing, field by field.
 *
 *   named by the server    a position, a deposit or a coin is only ever one the server's own read of the wallet listed; nothing of it is typed
 *   nothing lost           a saved condition this form cannot show in parts is kept whole and said in words, never dropped or simplified. One that was not touched is sent back as it was
 *   only what can work     a figure this deployment does not read, or the position does not state, is not offered, and neither is a workflow FloFi could never build for it
 *
 * The rules themselves stay in `automations/guardian.ts`: every value is read by them here, before the server reads it again. Pure: no I/O, no clock.
 */
import { AUTOMATION_AAVE_MARKETS } from '../domain/automation-markets';
import { compareDecimals } from '../automations/decimal';
import { COLLECT_DESTINATIONS, GUARDIAN_LIMITS, GUARDIAN_RECIPES, GUARDIAN_TARGET, GUARDIAN_TYPES, comparesMarkets, guardianChange, guardianMetrics, guardianMetricUnit, guardianPreset, guardianTypeText, readGuardianExpression, readGuardianRecipe, recipeReaches,
  CLAIMS_OF, targetKey, type GuardianExpression, type GuardianMetric, type GuardianMode, type GuardianPredicate, type GuardianRecipe, type GuardianScope, type GuardianType, type MarketChoice } from '../automations/guardian';
import { MARKET_NETWORKS } from '../automations/trigger';
import type { DefiPosition, PositionScan } from '../domain/defi-positions';
import { walletNetworks } from '../domain/condition-draft';
import { guardedPosition, guardianSettings, targetLine, walletKey, type GuardianEntry, type GuardianSettings, type GuardianWallet } from '../domain/guardian-view';
import { networkIdentity } from '../domain/network-registry';
import { PEGGED_ASSETS, PEGS } from '../domain/pegged-assets';
import type { PortfolioSnapshot, SnapshotRow } from '../domain/portfolio-snapshot';
import { DEFAULT_SLIPPAGE_BPS } from '../domain/slippage-policy';
import type { Language } from '../i18n/language';

// ── What can be watched ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────
type PositionScope = Extract<GuardianScope, { kind: 'POSITION' }>;
/** One position, or one deposit of it, as the server's own read listed it. */
export type WatchOption = { readonly key: string; readonly owner: GuardianWallet; readonly scope: PositionScope; readonly label: string; readonly types: readonly GuardianType[] };
/** One asset of a wallet, by its key in the snapshot (`<network>:<address | mint | native>`). */
export type AssetOption = { readonly key: string; readonly label: string };
const option = (owner: GuardianWallet, scope: PositionScope, label: string, types: readonly GuardianType[]): WatchOption =>
  ({ key: `${walletKey(owner)}|${targetKey(scope)}`, owner, scope, label: targetLine({ label, protocol: scope.protocol, network: scope.network }), types });
/** What one position of the wallet on screen can be watched for, from the very scan its card is drawn from. */
export function watchOptionsOf(owner: GuardianWallet, scan: Pick<PositionScan, 'chain' | 'protocol'>, rows: readonly DefiPosition[]): readonly WatchOption[] {
  const [first] = rows;
  if (!first) return [];
  const { network, protocol, positionId, kind } = guardedPosition(owner, scan, first);
  // BUILD-FLOFI-AVALANCHE-001: no Guardian is of Avalanche, so a position there has nothing to be watched for.
  if (network === 'avalanche') return [];
  const whole: PositionScope = { kind: 'POSITION', network, protocol, positionId, asset: null };
  if (kind === 'LIQUIDITY') return [option(owner, whole, first.assets.map(asset => asset.symbol).join('/'), ['LIQUIDITY', 'REWARDS'])];
  const deposits = new Map(rows.filter(row => row.type === 'SUPPLIED').flatMap(row => row.assets.map(asset => [`${network}:${owner.namespace === 'eip155' ? asset.address.toLowerCase() : asset.address}`, asset.symbol] as const)));
  return [option(owner, whole, first.lending?.label ?? protocol, ['LENDING']), ...[...deposits].map(([asset, symbol]) => option(owner, { ...whole, asset }, symbol, ['YIELD']))];
}
const ownRows = (snapshot: PortfolioSnapshot | null, owner: GuardianWallet): readonly SnapshotRow[] => {
  const index = snapshot?.wallets.findIndex(wallet => wallet.namespace === owner.namespace && walletKey({ namespace: owner.namespace, address: wallet.address }) === walletKey(owner)) ?? -1;
  // Only of the networks a Guardian can be of (`walletNetworks`): one it could not be saved for is not offered.
  return index < 0 ? [] : snapshot!.rows.filter(row => row.wallet === index && (walletNetworks(owner.namespace) as readonly string[]).includes(row.network));
};
/** Every position these wallets have in the snapshot. */
export function snapshotOptions(snapshot: PortfolioSnapshot | null, owners: readonly GuardianWallet[]): readonly WatchOption[] {
  return owners.flatMap(owner => {
    const positions = new Map<string, SnapshotRow[]>();
    for (const row of ownRows(snapshot, owner)) if (row.protocol && row.positionId && (row.kind === 'SUPPLIED' || row.kind === 'DEBT' || row.kind === 'LIQUIDITY')) {
      const key = `${row.network}|${row.protocol}|${row.positionId}`, rows = positions.get(key);
      if (rows) rows.push(row); else positions.set(key, [row]);
    }
    return [...positions.values()].flatMap((rows): WatchOption[] => {
      const { network, protocol, positionId } = rows[0]!, whole: PositionScope = { kind: 'POSITION', network, protocol: protocol!, positionId: positionId!, asset: null }, symbols = [...new Set(rows.map(row => row.asset.symbol))];
      if (rows.some(row => row.kind === 'LIQUIDITY')) return [option(owner, whole, symbols.join('/'), ['LIQUIDITY', 'REWARDS'])];
      return [option(owner, whole, symbols.join(', '), ['LENDING']), ...rows.filter(row => row.kind === 'SUPPLIED').map(row => option(owner, { ...whole, asset: row.asset.key }, row.asset.symbol, ['YIELD']))];
    });
  });
}
/** What a scope takes at most (`automations/guardian.ts`). */
const MAX_ASSETS = 12;
/** The assets a Guardian of this kind can be narrowed to: what these wallets hold, the largest first, and the two coins every network's peg is followed by. */
export function assetOptions(type: GuardianType, snapshot: PortfolioSnapshot | null, owners: readonly GuardianWallet[], chosen: readonly string[]): readonly AssetOption[] {
  const label = (symbol: string, network: string) => targetLine({ label: symbol, protocol: null, network }), found = new Map<string, string>(), networks: readonly string[] = owners.flatMap(owner => walletNetworks(owner.namespace));
  const rows = owners.flatMap(owner => ownRows(snapshot, owner)).filter(row => type === 'STABLECOIN' ? PEGS.has(row.asset.key) : type === 'YIELD' ? row.kind === 'SUPPLIED' : row.kind === 'LIQUID' && row.catalog);
  for (const row of [...rows].sort((a, b) => compareDecimals(b.valueUsd ?? '0', a.valueUsd ?? '0') ?? 0)) if (found.size < MAX_ASSETS) found.set(row.asset.key, label(row.asset.symbol, row.network));
  if (type === 'STABLECOIN') for (const coin of PEGGED_ASSETS.values()) if (coin.feed && networks.includes(coin.network)) found.set(coin.key, label(coin.symbol, coin.network));
  // One that was chosen before and is not held now stays, by what its key still says.
  for (const key of chosen) if (!found.has(key)) { const coin = PEGS.get(key), network = key.slice(0, key.indexOf(':')), address = key.slice(network.length + 1); found.set(key, label(coin?.symbol ?? (address === 'native' ? networkIdentity(network)?.name ?? network : `${address.slice(0, 6)}…${address.slice(-4)}`), network)); }
  return [...found].map(([key, text]) => ({ key, label: text }));
}

// ── The draft ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** RISE and FALL compare how far the figure moved since the first check; every other one compares the figure itself. */
export type DraftComparison = 'LT' | 'LTE' | 'GT' | 'GTE' | 'RISE' | 'RISE_LEAST' | 'FALL' | 'FALL_LEAST';
export type DraftCondition = { readonly id: string; readonly metric: GuardianMetric; readonly comparison: DraftComparison; /** As typed. */ readonly value: string; /** `minTvl` as typed; empty: none. */ readonly market: { readonly networks: readonly string[]; readonly minTvl: string } | null };
export type DraftRecipe = { readonly kind: GuardianRecipe['kind'] | null; readonly metric: 'HEALTH_FACTOR' | 'LTV'; readonly goal: string; /** Percent on each side; empty: as wide as now. */ readonly width: string; readonly wide: boolean;
  /** Percent. */ readonly slippage: string; /** The coin to convert into. */ readonly coin: 'USDC' | 'USDT'; readonly keep: string };
export type GuardianDraftForm = {
  readonly type: GuardianType; /** What the person called it; null: FloFi's own name for what it watches. */ readonly named: string | null; readonly wallets: readonly string[];
  /** The key of the one position it watches; null: everything of its kind. */ readonly position: string | null;
  readonly networks: readonly string[]; readonly protocols: readonly string[]; readonly assets: readonly string[];
  readonly conditions: readonly DraftCondition[]; readonly any: boolean; /** Minutes the condition has to hold; 0: none. */ readonly hold: number; readonly every: number; readonly ids: { readonly group: string; readonly hold: string };
  /** A saved condition this form cannot show in parts. It is sent back exactly as it is until the person starts over. */ readonly kept: GuardianExpression | null;
  readonly mode: GuardianMode; readonly recipe: DraftRecipe; /** A saved conversion's own coins, while the person does not choose another. */ readonly to: Readonly<Record<string, string>> | null;
  readonly cooldown: number; readonly recovery: boolean; readonly telegram: boolean; readonly timezone: string };

export const HOLDS = [0, 10, 30, 60, 120, 360, 720, 1_440, 4_320, 10_080] as const;
export const INTERVALS = [5, 15, 30, 60, 240, 1_440] as const;
export const COOLDOWNS = [60, 180, 360, 720, 1_440, 4_320, 10_080] as const;
/** Which way each figure is worth being told about, where a preset does not say it. */
const DIRECTION: Readonly<Record<GuardianMetric, DraftComparison>> = { HEALTH_FACTOR: 'LT', LTV: 'GT', LIQUIDATION_DISTANCE: 'LT', COLLATERAL_USD: 'FALL', DEBT_USD: 'RISE', BORROW_APY: 'RISE', SUPPLY_APY: 'LT', MARKET_LIQUIDITY_USD: 'LT', IN_RANGE: 'LT',
  CLAIMABLE_USD: 'GT', RANGE_DISTANCE: 'LT', POOL_APY: 'LT', IMPERMANENT_LOSS: 'GT', POSITION_USD: 'FALL', POOL_TVL_USD: 'FALL', FEES_USD: 'GT', FEES_EARNED_USD: 'GT', PEG_DEVIATION: 'GT', EXPOSURE_USD: 'GT', MARKET_APY: 'LT', MARKET_APY_BASE: 'LT', MARKET_APY_REWARD: 'LT', MARKET_TVL_USD: 'FALL', BETTER_APY: 'GTE',
  AVAILABLE_BALANCE: 'GT', AVAILABLE_USD: 'GT', BEST_APY: 'GT', ALLOCATION_DRIFT: 'GT' };
const LEVELS: readonly DraftComparison[] = ['LT', 'LTE', 'GT', 'GTE'];
const HERE = { networks: [], minTvl: '' } as const;
export const moves = (comparison: DraftComparison): boolean => !LEVELS.includes(comparison);
/** The comparisons a figure takes. "At least" of a change is only listed for a saved condition that says it. */
export function comparisonsOf({ metric, comparison }: Pick<DraftCondition, 'metric' | 'comparison'>): readonly DraftComparison[] {
  if (metric === 'IN_RANGE') return ['LT', 'GTE'];
  return [...LEVELS, ...guardianChange(metric) ? ['RISE', 'FALL'] as const : [], ...comparison === 'RISE_LEAST' || comparison === 'FALL_LEAST' ? [comparison] : []];
}
const CHANGES: Readonly<Partial<Record<DraftComparison, { readonly comparison: GuardianPredicate['comparison']; readonly sign: '' | '-' }>>> = { RISE: { comparison: 'GT', sign: '' }, RISE_LEAST: { comparison: 'GTE', sign: '' }, FALL: { comparison: 'LT', sign: '-' }, FALL_LEAST: { comparison: 'LTE', sign: '-' } };
/** A number as a person types it, in either language's decimal mark. Anything else goes on as it is, and is refused where it is read. */
export const typedNumber = (text: string): string => { const value = text.trim(); return /^-?[0-9]+,[0-9]+$/.test(value) ? value.replace(',', '.') : value; };
function predicateOf({ id, metric, comparison, value, market }: DraftCondition): GuardianPredicate {
  const change = CHANGES[comparison], typed = metric === 'IN_RANGE' ? '1' : typedNumber(value);
  return { op: 'IS', id, metric, comparison: change?.comparison ?? comparison as GuardianPredicate['comparison'], value: change ? `${change.sign}${typed}` : typed, ...change ? { change: true as const } : {},
    ...market ? { market: { networks: market.networks, minTvlUsd: market.minTvl.trim() ? typedNumber(market.minTvl) : null } } : {} };
}
function conditionOf({ id, metric, comparison, value, change, market }: GuardianPredicate): DraftCondition | null {
  const found = !change ? comparison : (Object.keys(CHANGES) as DraftComparison[]).find(key => CHANGES[key]!.comparison === comparison && (CHANGES[key]!.sign === '-') === value.startsWith('-'));
  return found ? { id, metric, comparison: found, value: change ? value.replace('-', '') : value, market: market ? { networks: market.networks, minTvl: market.minTvlUsd ?? '' } : null } : null;
}
type Parts = Pick<GuardianDraftForm, 'conditions' | 'any' | 'hold' | 'every' | 'ids'>;
/** A condition in the parts this form shows: up to four comparisons, together or any of them, for a time or at once. Null: it is written in another shape. */
export function conditionParts({ root, checkEveryMinutes: every }: GuardianExpression): Parts | null {
  const held = root.op === 'SUSTAINED' ? root : null, node = held ? held.node : root, group = node.op === 'AND' || node.op === 'OR' ? node : null;
  const conditions = (group ? group.nodes : [node]).map(item => item.op === 'IS' ? conditionOf(item) : null);
  return conditions.every((item): item is DraftCondition => item !== null) ? { conditions, any: group?.op === 'OR', hold: held?.minutes ?? 0, every, ids: { group: group?.id ?? 'a1', hold: held?.id ?? 's1' } } : null;
}
export function expressionOf({ conditions, any, hold, every, ids, kept }: Parts & Pick<GuardianDraftForm, 'kept'>): GuardianExpression {
  if (kept) return { ...kept, checkEveryMinutes: every };
  const nodes = conditions.map(predicateOf), node: GuardianExpression['root'] = nodes.length === 1 ? nodes[0]! : { op: any ? 'OR' : 'AND', id: ids.group, nodes };
  return { version: 1, root: hold ? { op: 'SUSTAINED', id: ids.hold, minutes: hold, node } : node, checkEveryMinutes: every };
}

// ── What this deployment, these wallets and this position can answer ─────────────────────────────────────────────────────────────────────
export type FormContext = { /** What the deployment reads (`GuardiansView.metrics`). */ readonly metrics: readonly GuardianMetric[]; readonly wallets: readonly GuardianWallet[]; readonly options: readonly WatchOption[] };
export const positionOf = (draft: Pick<GuardianDraftForm, 'position'>, { options }: Pick<FormContext, 'options'>): WatchOption | null => options.find(item => item.key === draft.position) ?? null;
const ownersOf = (draft: Pick<GuardianDraftForm, 'wallets'>, { wallets }: Pick<FormContext, 'wallets'>): readonly GuardianWallet[] => wallets.filter(wallet => draft.wallets.includes(walletKey(wallet)));
/** Whether everything it watches is on Aave, the only protocol with a health factor. */
export function onAave(draft: Pick<GuardianDraftForm, 'position' | 'wallets' | 'networks' | 'protocols'>, context: Pick<FormContext, 'options' | 'wallets'>): boolean {
  const position = positionOf(draft, context), owners = ownersOf(draft, context);
  if (position) return position.scope.protocol === 'Aave V3';
  return draft.protocols.length ? draft.protocols.every(name => name === 'Aave V3') : draft.networks.length ? !draft.networks.includes('solana') : owners.length > 0 && owners.every(owner => owner.namespace === 'eip155');
}
/** Whether something it watches states what can be claimed, and whether FloFi can have opened it: a figure nothing here states is not offered (`service.ts` would refuse it). */
function stated(metric: GuardianMetric, draft: Pick<GuardianDraftForm, 'type' | 'position' | 'wallets' | 'networks' | 'protocols'>, context: Pick<FormContext, 'options' | 'wallets'>): boolean {
  if (metric !== 'CLAIMABLE_USD' && metric !== 'IMPERMANENT_LOSS' && metric !== 'FEES_EARNED_USD') return true;
  const position = positionOf(draft, context), owners = ownersOf(draft, context), reached = (protocol: string) => { const solana = protocol !== 'Aave V3' && protocol !== 'Uniswap V3';
    return draft.networks.length ? draft.networks.some(network => (network === 'solana') === solana) : !owners.length || owners.some(owner => (owner.namespace === 'solana') === solana); };
  const names = metric === 'CLAIMABLE_USD' ? CLAIMS_OF[draft.type] ?? [] : ['Uniswap V3', 'Orca Whirlpools'];
  return position ? names.includes(position.scope.protocol) : names.some(name => (!draft.protocols.length || (draft.protocols as readonly string[]).includes(name)) && reached(name));
}
/** The figures that can be compared here. An amount of units is about one asset, so it needs one. */
export const metricsFor = (draft: Pick<GuardianDraftForm, 'type' | 'position' | 'wallets' | 'networks' | 'protocols' | 'assets'>, context: FormContext): readonly GuardianMetric[] => guardianMetrics(draft.type)
  .filter(metric => context.metrics.includes(metric) && (metric !== 'HEALTH_FACTOR' || onAave(draft, context)) && stated(metric, draft, context) && (metric !== 'AVAILABLE_BALANCE' || draft.assets.length === 1));
/** The kinds this deployment can read something of, and, for one position, the ones it can be watched for. */
export const typesFor = ({ metrics, options }: Pick<FormContext, 'metrics' | 'options'>, fixed: boolean): readonly GuardianType[] =>
  GUARDIAN_TYPES.filter(type => guardianMetrics(type).some(metric => metrics.includes(metric)) && (!fixed || options.some(item => item.types.includes(type))));
/** Whether all it watches is on Raydium, which FloFi reads and prepares nothing for. */
const readsOnly = (draft: Pick<GuardianDraftForm, 'position'> & Partial<Pick<GuardianDraftForm, 'protocols'>>, context: Pick<FormContext, 'options'>): boolean => { const position = positionOf(draft, context), names = position ? [position.scope.protocol] : draft.protocols ?? []; return names.length > 0 && names.every(name => name === 'Raydium CLMM'); };
/** What FloFi can prepare for it. A deposit inside a Jupiter vault cannot be moved to another market (`server/guardian-prepare.ts`), and a conversion needs a coin where it looks. */
export const recipesFor = (draft: Pick<GuardianDraftForm, 'type' | 'position' | 'wallets' | 'networks' | 'assets'> & Partial<Pick<GuardianDraftForm, 'protocols'>>, context: Pick<FormContext, 'options' | 'wallets'>): readonly GuardianRecipe['kind'][] =>
  readsOnly(draft, context) ? [] : GUARDIAN_RECIPES[draft.type].filter(kind => recipeReaches(kind, positionOf(draft, context)?.scope ?? { kind: 'WALLET', networks: draft.networks, protocols: draft.protocols ?? [], assets: [] }, ownersOf(draft, context).map(owner => owner.namespace))).filter(kind => kind === 'MIGRATE' ? !positionOf(draft, context)?.scope.positionId.includes(':JUPITER_VAULT:') : kind !== 'CONVERT' || coinsFor(draft, context).length > 0);

/** The networks these wallets live on where something of this kind can be: a loan or a deposit is only where a lending market is. */
const LENDING: ReadonlySet<string> = new Set([...AUTOMATION_AAVE_MARKETS.flatMap(market => networkIdentity(market.chain)?.key ?? []), 'solana']);
export const networksFor = (type: GuardianType, owners: readonly GuardianWallet[]): readonly string[] =>
  [...new Set<string>(owners.flatMap(owner => walletNetworks(owner.namespace)))].filter(network => type !== 'LENDING' && type !== 'YIELD' || LENDING.has(network));

const COIN_FEEDS = ['USDC', 'USDT'] as const;
const networksOf = (draft: Pick<GuardianDraftForm, 'networks' | 'assets'>, owners: readonly GuardianWallet[]): readonly string[] =>
  draft.networks.length ? draft.networks : draft.assets.length ? draft.assets.map(key => key.slice(0, key.indexOf(':'))) : owners.flatMap(owner => walletNetworks(owner.namespace));
const coinOn = (coin: 'USDC' | 'USDT', networks: readonly string[]): Readonly<Record<string, string>> => Object.fromEntries([...PEGGED_ASSETS.values()].filter(item => item.feed === coin && networks.includes(item.network)).map(item => [item.network, item.key]));
/** The coins it can convert into: the issuer's own on some network it looks at, and never the only one it watches. */
export function coinsFor(draft: Pick<GuardianDraftForm, 'assets' | 'networks' | 'wallets'>, context: Pick<FormContext, 'wallets'>): readonly ('USDC' | 'USDT')[] {
  const watched = draft.assets.map(key => PEGGED_ASSETS.get(key)?.feed ?? null), networks = networksOf(draft, ownersOf(draft, context));
  return COIN_FEEDS.filter(coin => (!watched.length || watched.some(item => item !== coin)) && Object.keys(coinOn(coin, networks)).length > 0);
}
export const percentText = (bps: number): string => `${Math.floor(bps / 100)}${bps % 100 ? `.${String(bps % 100).padStart(2, '0').replace(/0+$/, '')}` : ''}`;
/** Basis points of a percent as typed, or null. */
export function percentBps(text: string): number | null {
  const [, whole, part = ''] = /^([0-9]{1,2})(?:\.([0-9]{1,2}))?$/.exec(typedNumber(text)) ?? [];
  return whole === undefined ? null : Number(whole) * 100 + Number(part.padEnd(2, '0'));
}
const NO_RECIPE: DraftRecipe = { kind: null, metric: 'HEALTH_FACTOR', goal: '', width: '', wide: false, slippage: percentText(DEFAULT_SLIPPAGE_BPS), coin: 'USDC', keep: '0' };
/** What it prepares, in the engine's own closed form; null while something of it is missing. */
export function recipeOf(draft: GuardianDraftForm, context: FormContext): GuardianRecipe | null {
  const { kind, metric, goal, width, wide, slippage, coin, keep } = draft.recipe, slippageBps = percentBps(slippage);
  switch (kind) {
    case null: return null;
    case 'REPAY': case 'ADD_COLLATERAL': return readGuardianRecipe({ kind, target: { metric, value: typedNumber(goal) } });
    case 'REBALANCE': return readGuardianRecipe({ kind, range: wide ? { kind: 'PERCENT', percent: typedNumber(width) } : { kind: 'KEEP_WIDTH' }, slippageBps });
    case 'CONVERT': return readGuardianRecipe({ kind, to: draft.to ?? coinOn(coin, networksOf(draft, ownersOf(draft, context))), slippageBps });
    case 'SUPPLY': return readGuardianRecipe({ kind, keep: typedNumber(keep) || '0' });
    case 'COLLECT_BRIDGE': return readGuardianRecipe({ kind, to: COLLECT_DESTINATIONS[0] });
    default: return readGuardianRecipe({ kind });
  }
}
export const recipeDraft = (recipe: GuardianRecipe | null): Pick<GuardianDraftForm, 'recipe' | 'to'> => {
  const kept = { ...NO_RECIPE, kind: recipe?.kind ?? null };
  switch (recipe?.kind) {
    case 'REPAY': case 'ADD_COLLATERAL': return { recipe: { ...kept, metric: recipe.target.metric, goal: recipe.target.value }, to: null };
    case 'REBALANCE': return { recipe: { ...kept, wide: recipe.range.kind === 'PERCENT', width: recipe.range.kind === 'PERCENT' ? recipe.range.percent : '', slippage: percentText(recipe.slippageBps) }, to: null };
    case 'CONVERT': return { recipe: { ...kept, coin: PEGGED_ASSETS.get(Object.values(recipe.to)[0] ?? '')?.feed ?? 'USDC', slippage: percentText(recipe.slippageBps) }, to: recipe.to };
    case 'SUPPLY': return { recipe: { ...kept, keep: recipe.keep }, to: null };
    default: return { recipe: kept, to: null };
  }
};

// ── Beginning and changing ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * What it prepares, fitted to what it watches now: a recipe that no longer applies is asked again, and so is a coin that is not there. A target of a loan in what the protocol
 * states: a number typed as a health factor is never read as a loan-to-value.
 */
function fitted(draft: GuardianDraftForm, context: FormContext): GuardianDraftForm {
  const { recipe } = draft, can = recipesFor(draft, context), mode = can.length || draft.mode !== 'PREPARE' ? draft.mode : 'NOTIFY', kind = recipe.kind && can.includes(recipe.kind) ? recipe.kind : mode === 'PREPARE' && can.length === 1 ? can[0]! : null, coins = kind === 'CONVERT' && !draft.to ? coinsFor(draft, context) : [recipe.coin];
  return { ...draft, mode, recipe: { ...recipe, kind, coin: coins.includes(recipe.coin) ? recipe.coin : coins[0]!, ...recipe.metric === 'HEALTH_FACTOR' && !onAave(draft, context) ? { metric: 'LTV' as const, goal: '' } : {} } };
}
/** The next free id of a comparison. */
const nextId = ({ conditions, ids }: Pick<GuardianDraftForm, 'conditions' | 'ids'>): string => { for (let n = 1; ; n++) if (![...conditions.map(item => item.id), ids.group, ids.hold].includes(`c${n}`)) return `c${n}`; };
export function newCondition(id: string, metric: GuardianMetric, aave: boolean, type: GuardianType): DraftCondition {
  const preset = conditionParts(guardianPreset(type, { aave }).expression)?.conditions.find(item => item.metric === metric);
  return { ...preset ?? { metric, comparison: DIRECTION[metric], value: '', market: comparesMarkets(metric) ? HERE : null }, id };
}
export function addCondition(draft: GuardianDraftForm, context: FormContext): GuardianDraftForm {
  const free = metricsFor(draft, context), metric = free.find(item => !draft.conditions.some(condition => condition.metric === item)) ?? free[0];
  return metric && draft.conditions.length < GUARDIAN_LIMITS.predicates ? { ...draft, conditions: [...draft.conditions, newCondition(nextId(draft), metric, onAave(draft, context), draft.type)] } : draft;
}
/** FloFi's starting point for this kind, with the figures that can be read here alone. Every value of it is shown and can be changed. */
function preset(type: GuardianType, base: GuardianDraftForm, context: FormContext): Parts & Pick<GuardianDraftForm, 'cooldown' | 'recovery' | 'kept'> {
  const aave = onAave(base, context), start = guardianPreset(type, { aave }), parts = conditionParts(start.expression)!, can = metricsFor({ ...base, type }, context), conditions = parts.conditions.filter(item => can.includes(item.metric));
  return { ...parts, conditions: conditions.length || !can[0] ? conditions : [newCondition('c1', can[0], aave, type)], cooldown: start.cooldownMinutes, recovery: start.recovery, kept: null };
}
/**
 * A new Guardian. `position`: the one it starts from; without it, everything of the first kind this deployment reads, in the wallet on screen. The time zone is the person's own: hours in a
 * saved condition and the history are said in it.
 */
export function newDraft(context: FormContext, start: { readonly type?: GuardianType; readonly position?: WatchOption | null; readonly wallet?: GuardianWallet | null; readonly timezone: string }): GuardianDraftForm {
  const { position = null } = start, type = start.type ?? position?.types[0] ?? typesFor(context, false)[0] ?? 'LENDING', first = position?.owner ?? context.wallets.find(wallet => start.wallet && walletKey(wallet) === walletKey(start.wallet)) ?? context.wallets[0];
  const base: GuardianDraftForm = { type, named: null, wallets: first ? [walletKey(first)] : [], position: position?.key ?? null, networks: [], protocols: [], assets: [], conditions: [], any: false, hold: 0, every: 15, ids: { group: 'a1', hold: 's1' }, kept: null,
    mode: 'NOTIFY', recipe: NO_RECIPE, to: null, cooldown: 360, recovery: true, telegram: true, timezone: start.timezone };
  return fitted({ ...base, ...preset(type, base, context) }, context);
}
/** A saved Guardian as this form shows it, or null for one this FloFi cannot read. */
export function savedDraft(entry: Pick<GuardianEntry, 'rules'>): { readonly draft: GuardianDraftForm; readonly option: WatchOption | null } | null {
  const settings = guardianSettings(entry), [rule] = entry.rules;
  if (!settings || !rule) return null;
  const { scope, expression } = settings, parts = conditionParts(expression), label = scope.kind === 'POSITION' ? entry.rules.flatMap(item => item.guardian?.report?.targets ?? []).find(target => target.positionId === scope.positionId)?.label ?? scope.protocol : '';
  const held = scope.kind === 'POSITION' ? option(rule.owner, scope, label, [settings.type]) : null, all = scope.kind === 'WALLET' ? scope : { networks: [], protocols: [], assets: [] };
  return { option: held, draft: { type: settings.type, named: settings.name, wallets: entry.rules.map(item => walletKey(item.owner)), position: held?.key ?? null, networks: all.networks, protocols: all.protocols, assets: all.assets,
    ...parts ?? { conditions: [], any: false, hold: 0, every: expression.checkEveryMinutes, ids: { group: 'a1', hold: 's1' } }, kept: parts ? null : expression, mode: settings.mode, ...recipeDraft(settings.recipe),
    cooldown: settings.cooldownMinutes, recovery: settings.recovery, telegram: settings.telegram, timezone: settings.timezone } };
}
/** Another kind starts again from its own preset: nothing of a condition about something else is carried over. */
export function withType(draft: GuardianDraftForm, type: GuardianType, context: FormContext): GuardianDraftForm {
  const kept = positionOf(draft, context), same = kept && !kept.types.includes(type) ? context.options.find(item => walletKey(item.owner) === walletKey(kept.owner) && item.scope.positionId === kept.scope.positionId && item.types.includes(type)) ?? null : kept;
  const base = { ...draft, type, position: same?.key ?? null, protocols: [], assets: [], networks: GUARDIAN_TARGET[type] === 'ASSET' || !same ? draft.networks : [], recipe: NO_RECIPE, to: null, mode: draft.mode === 'PREPARE' ? 'NOTIFY' as const : draft.mode };
  return fitted({ ...base, ...preset(type, base, context) }, context);
}
/**
 * The draft after what it watches changed. A comparison that cannot be read there gives way to the preset, so nobody saves a health factor of a protocol that has none; the ones that still can are
 * left as the person wrote them.
 */
export function settled(draft: GuardianDraftForm, context: FormContext): GuardianDraftForm {
  const position = positionOf(draft, context), wallets = position ? [walletKey(position.owner)] : draft.wallets, owners = ownersOf({ wallets }, context), lives: readonly string[] = owners.flatMap(owner => walletNetworks(owner.namespace));
  const next = fitted({ ...draft, position: position?.key ?? null, wallets, networks: position ? [] : draft.networks.filter(network => lives.includes(network)), assets: position ? [] : draft.assets.filter(key => lives.includes(key.slice(0, key.indexOf(':')))), protocols: position ? [] : draft.protocols }, context);
  if (next.kept) return next;
  const can = metricsFor(next, context), conditions = next.conditions.filter(item => can.includes(item.metric));
  return { ...next, ...conditions.length ? { conditions } : (({ conditions: again, any, hold, ids }) => ({ conditions: again, any, hold, ids }))(preset(next.type, next, context)) };
}
/** How often it looks can be longer than what the condition has to hold: then it holds for one interval at least. */
export const holdsFor = (every: number): readonly number[] => HOLDS.filter(minutes => minutes === 0 || minutes >= every);
export const withEvery = (draft: GuardianDraftForm, every: number): GuardianDraftForm => ({ ...draft, every, hold: draft.hold === 0 ? 0 : Math.max(draft.hold, holdsFor(every).find(minutes => minutes > 0) ?? every) });

// ── What is sent, or what is missing ─────────────────────────────────────────────────────────────────────────────────────────────────────
const NAME_MAX = 80;
/** FloFi's own name for what it watches: "Loan Guardian · Aave V3 · Base". */
export function ownName(draft: Pick<GuardianDraftForm, 'type' | 'position'>, context: Pick<FormContext, 'options'>, language: Language): string {
  const position = positionOf(draft, context), name = `${guardianTypeText(draft.type, language)}${position ? ` · ${position.label}` : ''}`;
  return name.length > NAME_MAX ? `${name.slice(0, NAME_MAX - 1)}…` : name;
}
/** Each field by name; a comparison by its id. The value is a catalog sentence or a closed code. */
export type DraftProblems = ReadonlyMap<string, string>;
export type DraftRead = { readonly ok: true; readonly settings: GuardianSettings; readonly wallets: readonly GuardianWallet[] } | { readonly ok: false; readonly problems: DraftProblems };
/** `ENTER_NUMBER`: nothing that is a number was typed. Any other code is the rule's own. */
export const ENTER_NUMBER = 'ENTER_NUMBER';
const NUMBER = /^-?[0-9]+(?:\.[0-9]+)?$/;
function conditionProblem(condition: DraftCondition, type: GuardianType): string | null {
  const leaf = predicateOf(condition), read = readGuardianExpression({ version: 1, root: leaf, checkEveryMinutes: 60 }, type);
  return condition.metric !== 'IN_RANGE' && (!NUMBER.test(typedNumber(condition.value)) || moves(condition.comparison) && condition.value.trim().startsWith('-')) ? ENTER_NUMBER
    : condition.market?.minTvl.trim() && !NUMBER.test(typedNumber(condition.market.minTvl)) ? ENTER_NUMBER : read.ok ? null : read.code;
}
export function readDraft(draft: GuardianDraftForm, context: FormContext, language: Language): DraftRead {
  const problems = new Map<string, string>(), position = positionOf(draft, context), owners = ownersOf(draft, context), { kind, width, goal, slippage, keep } = draft.recipe;
  if (!owners.length) problems.set('wallets', 'GUARDIAN_WALLET_REQUIRED');
  if (owners.length > GUARDIAN_LIMITS.wallets) problems.set('wallets', 'GUARDIAN_TOO_MANY_WALLETS');
  const name = (draft.named ?? ownName(draft, context, language)).trim();
  if (!name || name.length > NAME_MAX) problems.set('name', 'AUTOMATION_NAME_INVALID');
  if (!draft.kept) for (const condition of draft.conditions) { const problem = conditionProblem(condition, draft.type); if (problem) problems.set(condition.id, problem); }
  const recipe = draft.mode === 'PREPARE' ? recipeOf(draft, context) : null;
  if (draft.mode === 'PREPARE' && !recipe) {
    const missing = (field: string, text: string, code = 'CONDITION_THRESHOLD_INVALID') => problems.set(field, NUMBER.test(typedNumber(text)) ? code : ENTER_NUMBER), bps = percentBps(slippage), limit = bps !== null && bps >= 1 && bps <= 300;
    if (kind === null) problems.set('recipe', 'GUARDIAN_RECIPE_INVALID');
    else if (kind === 'REPAY' || kind === 'ADD_COLLATERAL') missing('goal', goal, 'GUARDIAN_PREPARE_GOAL_INVALID');
    else if (kind === 'SUPPLY') missing('keep', keep);
    else if (!limit) missing('slippage', slippage);
    else if (kind === 'REBALANCE') missing('width', width);
    else problems.set('recipe', 'GUARDIAN_PREPARE_DESTINATION_MISSING');
  }
  const read = readGuardianExpression(expressionOf(draft), draft.type);
  if (!problems.size && !read.ok) problems.set('condition', read.code);
  if (problems.size || !read.ok) return { ok: false, problems };
  const scope: GuardianScope = position?.scope ?? { kind: 'WALLET', networks: draft.networks, protocols: draft.protocols, assets: draft.assets };
  return { ok: true, wallets: owners, settings: { name, type: draft.type, mode: draft.mode, scope, expression: read.expression, cooldownMinutes: draft.cooldown, recovery: draft.recovery, recipe, timezone: draft.timezone, telegram: draft.telegram } };
}
/** What follows a number of this comparison, and whether it comes before it. */
export function unitOf({ metric, comparison }: Pick<DraftCondition, 'metric' | 'comparison'>): 'USD' | 'PERCENT' | 'POINTS' | 'NONE' {
  const unit = moves(comparison) ? guardianChange(metric) : guardianMetricUnit(metric);
  return unit === 'USD' || unit === 'PERCENT' || unit === 'POINTS' ? unit : 'NONE';
}
/** Everywhere FloFi reads lending markets, for a comparison with the ones of other networks. */
export const ANY_NETWORK: readonly string[] = [...MARKET_NETWORKS].sort();
export const marketChoice = ({ networks }: Pick<MarketChoice, 'networks'>): 'HERE' | 'ANY' | 'SOME' => !networks.length ? 'HERE' : networks.length === ANY_NETWORK.length ? 'ANY' : 'SOME';
