// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001 (P04, P05, P06): what one check of a Stablecoin, Yield or Idle balance Guardian reads, coin by coin or deposit by deposit. Read-only: it
 * proposes, prepares and moves nothing, and it asks no model.
 *
 *   STABLECOIN  the distance from its peg (one dollar, one euro or one real) of every pegged coin (`domain/pegged-assets.ts`) the wallet has in it, supplied or in pools, or of the coins its owner named. Named
 *               coins need no wallet at all. At least one whole coin: less is dust, counted in coins because a value in dollars would drop out exactly while the coin falls.
 *   YIELD       each deposit in a market FloFi reads (Aave V3, Kamino Lend, Jupiter Lend Earn): that market's figures, and the highest rate FloFi could use for the same asset
 *               elsewhere. Read by market id, from the market itself: the wallet only says which deposits there are.
 *   IDLE        what is free of each asset: its balance, minus the native coin kept for fees, minus what open work still needs (`commitments.ts`). Never a deposit, never a receipt.
 *
 * A figure that was not read whole is a closed code, so the comparison is UNKNOWN: never zero, never the part that was read, never a guess. Every coin and deposit of the scope is
 * returned, in one stable order; choosing how many to follow is the evaluator's. A coin or deposit that a COMPLETE read does not list was sold or withdrawn; a PARTIAL one proves nothing.
 *
 * One Guardian can be the rules of several wallets, with one scope between them: what it names on a network this wallet cannot be on is another wallet's rule's, and no gap here.
 *
 * Market prices: what the wallet holds is priced by a market source for idle balances, whose floor of one dollar decides which of them there are, and for a coin only when dollars are compared:
 * a peg is asked of each coin by itself.
 *
 * Peg: a verified dollar feed (Chainlink, for USDC and USDT) is read first and answers alone while it says the coin is near its peg. When it says the coin is off, the market price
 * of the exact address is asked too, if enough money stands behind it to be an opinion, and when the two answer the comparison differently nobody is told (PEG_SOURCES_DISAGREE). A
 * second source that does not answer does not disagree. Every other coin has only that market price, and then the money behind it is required. Known limits of the feed: it is of the
 * issuer's coin on Base, so a coin that trades below its peg on another network alone is not seen; and it moves on 0.3% or once a day, so a smaller slip, or a market that falls
 * while the feed is silent, is not either. A euro or a real coin is its own market price against its currency's rate (Chainlink): its price in dollars alone says nothing of its peg.
 */
import { SOLANA_LENDING_PROFILES, solanaLendingAssetOf } from '@defi-workflow-engine/action-registry';
import { AUTOMATION_AAVE_MARKETS } from '../domain/automation-markets.ts';
import { nativeReserveOf } from '../domain/native-reserve.ts';
import { networkIdentity } from '../domain/network-registry.ts';
import { PEGS, type PeggedAsset } from '../domain/pegged-assets.ts';
import { centsText, valueCents } from '../domain/portfolio-intelligence.ts';
import { DISCOVERY_LIQUIDITY_FLOOR_USD, ownedRows, type PortfolioSnapshot, type SnapshotRow } from '../domain/portfolio-snapshot.ts';
import { freeOf } from '../domain/spendable-balance.ts';
import { crossNetworkAsset, marketOfPosition, protocolKey } from '../domain/yield-comparison.ts';
import { aaveSupplyExecution, aaveYieldProfile, solanaSupplyExecution, solanaYieldMarket } from '../domain/yield-execution.ts';
import { aaveYieldId, solanaLendingYieldId, yieldAssetKey, type YieldMarket } from '../domain/yield-market.ts';
import { committedTo, type CommitmentReader, type Commitments } from './commitments.ts';
import { bounded, failed, fresh, joined, LENDING, MAX_AGE_MS, networkGap, noUnits, older, PORTFOLIO_SOURCE, provedAbsent, reading, valueOf, type Failed, type Rate, type ReadSources } from './condition-observer.ts';
import { canonicalDecimal, compareDecimals, formatScaled, percentOf, subtractDecimals } from './decimal.ts';
import { leavesOf, nativeAsset, predicateTruth, yieldSubjectKey, type Reading } from './expression.ts';
import { scopeNames, targetKey, type Guardian, type GuardianMetric, type GuardianObserved, type GuardianObserver, type GuardianPredicate, type GuardianSubject, type MarketChoice } from './guardian.ts';
import { tokenObservationFresh, type TokenObservation, type TokenPriceResult, type TokenPriceSource } from './market-source.ts';
import type { PriceSource } from './price-source.ts';
import { marketTokenKey, type MarketToken } from './trigger.ts';

export type AssetGuardianDeps = {
  /** Market prices by exact address: the one source of a coin without a verified feed, and the second opinion on one that has. Null: this deployment has none. */ readonly tokens: TokenPriceSource | null;
  readonly price: PriceSource;
  /** What the wallet's open work still needs. Absent or null: nothing free can be stated (COMMITMENTS_NOT_READ). */ readonly commitments?: CommitmentReader | null;
};
/** The metrics of these three types this deployment can read; a Guardian that needs another one is refused when it is created. */
export function assetGuardianMetrics(has: Pick<AssetGuardianDeps, 'price' | 'tokens' | 'commitments'> & { readonly yields: boolean; readonly portfolio: boolean }): readonly GuardianMetric[] {
  const feed = has.price.id !== 'off' && (has.price.assets.includes('USDC') || has.price.assets.includes('USDT'));
  return [...feed || has.tokens ? ['PEG_DEVIATION' as const] : [], ...has.portfolio ? ['EXPOSURE_USD' as const] : [],
    ...has.portfolio && has.yields ? ['MARKET_APY', 'MARKET_APY_BASE', 'MARKET_APY_REWARD', 'MARKET_TVL_USD', 'MARKET_LIQUIDITY_USD', 'BETTER_APY', 'BEST_APY'] as const : [],
    ...has.portfolio && has.commitments ? ['AVAILABLE_BALANCE', 'AVAILABLE_USD'] as const : []];
}

type Input = Parameters<GuardianObserver['observe']>[0];
type Target = GuardianObserved['targets'][number];
/** One network or protocol of the scope. `proves`: what it does not list is not there. `code`: why it does not. */
type Part = { readonly read: boolean; readonly proves: boolean; readonly code: string };
type Scan = PortfolioSnapshot['coverage']['protocols'][number];
type WalletScope = Extract<Guardian['scope'], { kind: 'WALLET' }>;
type Reads = { readonly sources: ReadSources; readonly deps: AssetGuardianDeps; readonly now: Date };
/** An asset of a snapshot by its key: `<network>:<address | native>`. */
export type AssetRef = { readonly network: string; /** Null: the native asset. */ readonly address: string | null };
export const assetOfKey = (key: string): AssetRef => { const at = key.indexOf(':'), address = key.slice(at + 1); return { network: key.slice(0, at), address: address === 'native' ? null : address }; };
/** `rows`: what the wallet has of it, for what it is worth when all of them have a value. */
const target = (subject: GuardianSubject, readings: ReadonlyMap<string, Reading>, rows: readonly SnapshotRow[] = []): Target => {
  const sum = rows.length ? valueOf(rows) : null;
  return { subject, state: 'OPEN', readings, ...sum?.ok ? { worth: sum.usd } : {} };
};
function assetSubject(key: string, symbol: string | null): GuardianSubject {
  const { network, address } = assetOfKey(key);
  return { key, label: symbol ?? (address === null ? key : `${address.slice(0, 6)}…${address.slice(-4)}`), network, protocol: null, positionId: null, asset: key, symbol };
}
/** What a coin counts as held in: the wallet, a deposit, a pool. A receipt stands for a deposit that is listed itself, and a debt is the opposite of holding. */
const HELD: ReadonlySet<SnapshotRow['kind']> = new Set(['LIQUID', 'SUPPLIED', 'LIQUIDITY']);
const UNITS = /^[0-9]{1,78}$/, ONE_DOLLAR = '1', ONE_CENT = '0.01';
const byKey = (a: Target, b: Target) => a.subject.key < b.subject.key ? -1 : a.subject.key > b.subject.key ? 1 : 0;
/** Whether everything the scope can be found in was read. `code`: the first reason it was not. */
function scanned(parts: readonly Part[]): Pick<GuardianObserved, 'scan' | 'code'> {
  const missing = parts.find(part => !part.proves), read = parts.some(part => part.read);
  return missing || !read ? { scan: read ? 'PARTIAL' : 'UNAVAILABLE', code: failed(missing?.code ?? 'POSITIONS_UNAVAILABLE').code } : { scan: 'COMPLETE', code: null };
}
const answered = ({ scan, code }: Pick<GuardianObserved, 'scan' | 'code'>, targets: readonly Target[]): GuardianObserved => ({ scan, code, targets: [...targets].sort(byKey) });
const nothing = (code: string): GuardianObserved => ({ scan: 'UNAVAILABLE', code, targets: [], ...code === 'PORTFOLIO_BUSY' ? { busy: true as const } : {} });
/** Each comparison of the Guardian for one target, by its id. */
const readingsOf = (leaves: readonly GuardianPredicate[], read: (leaf: GuardianPredicate) => Reading): ReadonlyMap<string, Reading> => new Map(leaves.map(leaf => [leaf.id, read(leaf)]));
const within = (networks: readonly string[], network: string) => !networks.length || networks.includes(network);
/** Whether a wallet of this kind can be on a network. One FloFi does not know is not said to be another wallet's. */
const livesOn = (owner: Input['owner'], network: string) => networkIdentity(network)?.chain.startsWith(`${owner.namespace}:`) !== false;
const AAVE_NETWORKS: ReadonlySet<string> = new Set(AUTOMATION_AAVE_MARKETS.flatMap(market => networkIdentity(market.chain)?.key ?? []));
/** What a scan does not list is not there: it was whole, or all it could not read was rates or what a liquidated position has left, and it is recent. */
const proves = (scan: Scan, snapshot: PortfolioSnapshot, now: Date) => (scan.status === 'COMPLETE' || scan.accounted === true) && fresh(scan.observedAt ?? snapshot.observedAt, now, MAX_AGE_MS.portfolio);
/** The networks a scope can be found in: the ones its owner named, else every one the snapshot read. A named one this deployment does not read is a gap; an unnamed one is not part of it. */
function networkParts(snapshot: PortfolioSnapshot, networks: readonly string[], whole: (item: PortfolioSnapshot['coverage']['networks'][number]) => boolean): readonly Part[] {
  const items = snapshot.coverage.networks;
  return (networks.length ? networks : items.filter(item => item.status !== 'NOT_ENABLED').map(item => item.network)).map(network => {
    const item = items.find(entry => entry.network === network);
    return { read: item?.status === 'COMPLETE' || item?.status === 'PARTIAL', proves: item !== undefined && whole(item), code: item?.status === 'NOT_ENABLED' ? 'PORTFOLIO_NETWORK_NOT_ENABLED' : item?.status === 'COMPLETE' ? 'PORTFOLIO_PARTIAL' : 'PORTFOLIO_NETWORK_UNAVAILABLE' };
  });
}
/** The protocols of a scope. One that is off here is a gap where its network is served, and where the owner named that network; one that does not exist on a network is nothing to read. */
const protocolParts = (snapshot: PortfolioSnapshot, now: Date, named: boolean, wanted: (scan: Scan) => boolean): readonly Part[] => snapshot.coverage.protocols.filter(wanted).flatMap((scan): readonly Part[] => {
  const code = scan.status === 'WALLET_UNVERIFIED' ? 'PORTFOLIO_WALLET_UNVERIFIED' : 'POSITIONS_UNAVAILABLE', off = scan.status === 'UNSUPPORTED';
  return off && !scan.notServed && !(named && (scan.protocol !== 'Aave V3' || AAVE_NETWORKS.has(scan.network))) ? [] : [{ read: scan.status === 'COMPLETE' || scan.status === 'PARTIAL', proves: !off && proves(scan, snapshot, now), code }];
});

// ── Stablecoins ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * The least reserves, over all of a coin's pools, that must stand behind a market price before it says anything about a peg: a hundred times what an unknown token needs to be
 * valued at all. In a plain pool that holds this much, a trade of about $1,250 moves the price by half a percent. Below it a price tells where one trade went, not where the coin is.
 */
export const PEG_RESERVE_FLOOR_USD = DISCOVERY_LIQUIDITY_FLOOR_USD * 100;
/** How far a price is from what one unit of its currency costs, in percent; exact enough that comparing it with a threshold answers like the exact ratio (`percentOf`). */
const awayFromPeg = (usd: string, peg = ONE_DOLLAR): string | null => { const away = subtractDecimals(usd, peg); return away === null ? null : percentOf(away.replace('-', ''), peg); };
/** Whether a distance is on the far side of the owner's threshold, whichever way the comparison is written: "more than 0.5%" and "less than 0.5%" ask about the same line. */
const offPeg = (leaf: GuardianPredicate, value: string): boolean => { const order = compareDecimals(value, leaf.value); return leaf.comparison === 'GT' || leaf.comparison === 'LTE' ? order === 1 : order !== null && order >= 0; };
const tokenOf = (coin: PeggedAsset): MarketToken => ({ network: coin.network as MarketToken['network'], mint: coin.address, decimals: coin.decimals, symbol: coin.symbol });
/** Every distance a Guardian compares, by coin and comparison. */
async function pegs(coins: readonly PeggedAsset[], leaves: readonly GuardianPredicate[], { sources, deps, now }: Reads): Promise<ReadonlyMap<string, ReadonlyMap<string, Reading>>> {
  if (!leaves.length || !coins.length) return new Map();
  const { tokens } = deps, fed = (coin: PeggedAsset) => coin.feed !== null && deps.price.id !== 'off' && deps.price.assets.includes(coin.feed);
  /** Each coin's market price, one request for all of them, shared with whoever asks at about the same time. */
  async function market(wanted: readonly PeggedAsset[]): Promise<ReadonlyMap<string, TokenPriceResult>> {
    const batch: MarketToken[] = [];
    let asked: ReturnType<TokenPriceSource['observe']> | null = null;
    return new Map(await Promise.all(wanted.map(async (coin): Promise<readonly [string, TokenPriceResult]> => {
      if (!tokens) return [coin.key, { ok: false, code: 'PRICE_SOURCE_OFF' }];
      const token = tokenOf(coin), result = await sources.once<TokenPriceResult>(now, `peg:${coin.key}`, () => { batch.push(token); return bounded<TokenPriceResult>(async () => {
        await Promise.resolve();
        return (await (asked ??= tokens.observe(batch, now))).get(marketTokenKey(token)) ?? { ok: false, code: 'PRICE_NOT_STATED' };
      }, code => ({ ok: false, code: `PRICE_${code}` })); }, value => value.ok);
      return [coin.key, result.ok && !tokenObservationFresh(result.observation, now, tokens.maxAgeMs) ? { ok: false, code: 'PRICE_STALE' } : result];
    })));
  }
  const feeds = await sources.prices([...new Set([...coins.filter(fed).map(coin => coin.feed!), ...coins.flatMap(coin => coin.currency ?? [])])].map(asset => ({ asset })), now), alone = await market(coins.filter(coin => !fed(coin)));
  const feedOf = (coin: PeggedAsset) => feeds.get(coin.feed!) ?? failed('READING_MISSING'), distance = (coin: PeggedAsset) => { const price = feedOf(coin); return price.ok ? awayFromPeg(price.usd) : null; };
  const opinions = await market(coins.filter(coin => { const value = fed(coin) ? distance(coin) : null; return tokens !== null && value !== null && leaves.some(leaf => offPeg(leaf, value)); }));
  const backing = (o: TokenObservation): string | null => o.reserveUsd === undefined || !Number.isFinite(o.reserveUsd) ? 'PEG_RESERVES_NOT_STATED' : o.reserveUsd < PEG_RESERVE_FLOOR_USD ? 'PEG_MARKET_TOO_THIN' : null;
  const ofMarket = (coin: PeggedAsset): Reading => {
    const result = alone.get(coin.key) ?? { ok: false as const, code: 'READING_MISSING' }, thin = result.ok ? backing(result.observation) : null;
    if (result.ok && !thin && coin.currency) {
      const rate = feeds.get(coin.currency) ?? failed('READING_MISSING'), { observation } = result;
      return !rate.ok ? failed('PEG_REFERENCE_UNAVAILABLE') : reading(awayFromPeg(observation.priceUsd, rate.usd), older(rate.observedAt, observation.observedAt), joined(rate.source, observation.source), rate.mocked || observation.evidence === 'MOCKED');
    }
    return !result.ok ? failed(result.code) : thin ? failed(thin) : reading(awayFromPeg(result.observation.priceUsd), result.observation.observedAt, result.observation.source, result.observation.evidence === 'MOCKED');
  };
  const ofFeed = (coin: PeggedAsset, leaf: GuardianPredicate): Reading => {
    const price = feedOf(coin);
    if (!price.ok) return price;
    const first = reading(awayFromPeg(price.usd), price.observedAt, price.source, price.mocked), answer = opinions.get(coin.key);
    if (!first.ok || !offPeg(leaf, first.value) || !answer?.ok || backing(answer.observation)) return first;
    const { observation } = answer, second = reading(awayFromPeg(observation.priceUsd), observation.observedAt, observation.source, observation.evidence === 'MOCKED');
    return predicateTruth(leaf, first) !== predicateTruth(leaf, second) ? failed('PEG_SOURCES_DISAGREE')
      : reading(first.value, older(price.observedAt, observation.observedAt), joined(price.source, observation.source), price.mocked || observation.evidence === 'MOCKED');
  };
  return new Map(coins.map(coin => [coin.key, readingsOf(leaves, leaf => fed(coin) ? ofFeed(coin, leaf) : ofMarket(coin))]));
}
/** What the wallet has of one coin now: in it, supplied and in pools. A pool gives up the other coin for the one that falls, so this is a figure of this moment. Debts are apart. */
function exposure(snapshot: PortfolioSnapshot, coin: PeggedAsset, now: Date): Reading {
  const network = snapshot.coverage.networks.find(item => item.network === coin.network), scans = snapshot.coverage.protocols.filter(scan => scan.network === coin.network), rows = ownedRows(snapshot).filter(row => row.asset.key === coin.key && HELD.has(row.kind));
  if (network?.status !== 'COMPLETE') return failed(network?.status === 'NOT_ENABLED' ? 'PORTFOLIO_NETWORK_NOT_ENABLED' : 'PORTFOLIO_NETWORK_UNAVAILABLE');
  if (!rows.some(row => row.kind === 'LIQUID') && !provedAbsent(coin, network.discovery)) return failed('PORTFOLIO_PARTIAL');
  // A figure needs more than the list: what a liquidated position has left is somewhere in it, and nobody can state it.
  if (scans.some(scan => scan.status === 'UNSUPPORTED' ? scan.notServed : !proves(scan, snapshot, now)) || snapshot.liquidated?.some(item => item.network === coin.network)) return failed('POSITIONS_UNAVAILABLE');
  const worth = valueOf(rows), times = [network.observedAt, ...scans.map(scan => scan.observedAt)].filter(at => at !== null);
  return worth.ok ? reading(worth.usd, times.length ? older(...times) : snapshot.observedAt, PORTFOLIO_SOURCE, snapshot.mocked) : worth;
}
/** The pegged coins the wallet has, one whole coin or more of each, and whether that is all of them. */
function heldPegs(snapshot: PortfolioSnapshot, networks: readonly string[], now: Date): Pick<GuardianObserved, 'scan' | 'code'> & { readonly coins: readonly PeggedAsset[] } {
  const units = new Map<string, bigint | null>();
  // A registered coin is itself wherever it was found: a thin local market or a missing price takes nothing away from its being held.
  for (const row of ownedRows(snapshot)) if (HELD.has(row.kind) && within(networks, row.network) && PEGS.has(row.asset.key)) {
    const held = units.get(row.asset.key), more = row.units !== null && UNITS.test(row.units) ? BigInt(row.units) : null;
    units.set(row.asset.key, held === null || more === null ? null : (held ?? 0n) + more);
  }
  const coins = [...units].flatMap(([key, total]) => { const coin = PEGS.get(key)!; return total === null || total >= 10n ** BigInt(coin.decimals) ? [coin] : []; });
  // A search for other tokens that failed may have missed a coin only it finds. One this deployment never makes is its stated limit, as in the snapshot's own totals: nothing was missed.
  const listed = new Set(units.keys()), whole = networkParts(snapshot, networks, item => item.status === 'COMPLETE' && (!networkGap(item) || [...PEGS.values()].every(coin => coin.network !== item.network || listed.has(coin.key) || provedAbsent(coin, item.discovery))));
  return { ...scanned([...whole, ...protocolParts(snapshot, now, false, scan => within(networks, scan.network))]), coins };
}
async function stablecoins({ owner, now }: Input, scope: WalletScope, leaves: readonly GuardianPredicate[], reads: Reads): Promise<GuardianObserved> {
  const named = scope.assets.length > 0, compared = leaves.some(leaf => leaf.metric === 'EXPOSURE_USD'), read = !named || compared ? await reads.sources.snapshot(owner, now, compared ? 'ALL' : 'UNPRICED') : null;
  if (!named && !read!.ok) return nothing(read!.code);
  const held = !named && read?.ok ? heldPegs(read.snapshot, scope.networks, now) : { scan: 'COMPLETE' as const, code: null, coins: scope.assets.flatMap(key => PEGS.get(key) ?? []) };
  const distances = await pegs(held.coins, leaves.filter(leaf => leaf.metric === 'PEG_DEVIATION'), reads);
  // A coin its owner named and FloFi registers no peg for stays a target that says so: dropping it would look like it is being watched.
  const strangers = named ? scope.assets.filter(key => !PEGS.has(key)) : [];
  return answered(held, [...held.coins.map(coin => target(assetSubject(coin.key, coin.symbol), readingsOf(leaves, leaf => leaf.metric === 'PEG_DEVIATION' ? distances.get(coin.key)?.get(leaf.id) ?? failed('READING_MISSING')
    : leaf.metric === 'EXPOSURE_USD' ? !read ? failed('READING_MISSING') : read.ok ? exposure(read.snapshot, coin, now) : read : failed('CONDITION_METRIC_UNAVAILABLE')),
    read?.ok ? ownedRows(read.snapshot).filter(row => row.asset.key === coin.key && HELD.has(row.kind)) : [])),
  ...strangers.map(key => target(assetSubject(key, null), readingsOf(leaves, () => failed('PEG_NOT_SUPPORTED'))))]);
}

// ── Yields ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * The registered markets FloFi could supply this exact asset to, on these networks (the asset's own when none is named). On another network it is the same issuer's asset or
 * nothing (`crossNetworkAsset`), and moving there needs a bridge. From the registry alone, so it says what can ever be an answer: on an EVM network there is one lender, and a
 * deposit in it has no other market there, however long a Guardian waits.
 */
export function suppliableMarkets(asset: AssetRef, networks: readonly string[]): readonly string[] {
  const key = yieldAssetKey(asset.network, asset.address), issuer = crossNetworkAsset(asset.network, asset.address);
  const same = (network: string, address: string | null) => network === asset.network ? yieldAssetKey(network, address) === key : issuer !== null && crossNetworkAsset(network, address) === issuer;
  return [...new Set(networks.length ? networks : [asset.network])].flatMap(network => network === 'solana'
    ? SOLANA_LENDING_PROFILES.flatMap(profile => profile.markets.flatMap(item => { const mint = solanaYieldMarket(item.id) ? solanaLendingAssetOf(item, 'supply')?.mint : undefined;
      return mint !== undefined && same('solana', mint) && solanaSupplyExecution(item.id).kind === 'EXECUTABLE' ? [solanaLendingYieldId(item.id)] : []; }))
    : (AUTOMATION_AAVE_MARKETS.find(item => networkIdentity(item.chain)?.key === network)?.reserves ?? []).flatMap(reserve => same(network, reserve.asset) && aaveSupplyExecution(network, reserve.asset).kind === 'EXECUTABLE' ? [aaveYieldId(network, reserve.asset)] : []));
}
/**
 * The market with the highest rate FloFi can supply this asset to now, other than `except`, or why nobody can say. A higher rate is not a better or safer market. Every market it
 * could be must have been read, with its rate, and with its size when the owner asked for one: the one that is missing may be it. A market this deployment does not serve, one that
 * takes no deposit now and one with an unusual rate are not offers. When all of them were read and none is one, that is an answer (NO_QUALIFYING_MARKET).
 */
export async function highestOffer(asset: AssetRef, choice: MarketChoice, except: string | null, sources: Pick<ReadSources, 'rates'>, now: Date): Promise<Rate> {
  const ids = suppliableMarkets(asset, choice.networks).filter(id => id !== except);
  if (!ids.length) return failed(except === null ? 'NO_LENDING_MARKET' : 'NO_OTHER_MARKET');
  const rates = await sources.rates(ids.map(id => ({ kind: 'MARKET', id })), now), offers: Extract<Rate, { ok: true }>[] = [];
  for (const id of ids) {
    const rate = rates.get(yieldSubjectKey({ kind: 'MARKET', id })) ?? failed('READING_MISSING');
    if (!rate.ok && rate.code !== 'YIELD_SOURCE_DISABLED') return rate;
    if (rate.ok && rate.market.execution.kind === 'EXECUTABLE' && !rate.market.outlier) offers.push(rate);
  }
  if (offers.some(offer => offer.market.apy === null)) return failed('YIELD_SOURCE_UNAVAILABLE');
  const higher = (a: YieldMarket, b: YieldMarket | undefined) => b === undefined || compareDecimals(a.apy, b.apy) === 1, { minTvlUsd } = choice;
  const large = minTvlUsd === null ? offers : offers.filter(offer => { const size = compareDecimals(offer.market.tvlUsd, minTvlUsd); return size !== null && size >= 0; });
  const best = large.reduce<(typeof offers)[number] | undefined>((top, offer) => higher(offer.market, top?.market) ? offer : top, undefined);
  if (minTvlUsd !== null && offers.some(offer => offer.market.tvlUsd === null && higher(offer.market, best?.market))) return failed('YIELD_TVL_NOT_STATED');
  return best ?? failed(NONE_QUALIFIES);
}
const NONE_QUALIFIES = 'NO_QUALIFYING_MARKET';
/**
 * A comparison with the best offer. When every market was read and none qualifies, no rate is above anything: "more than" is false, so an alert about an offer that closed ends and
 * the next offer is told. It is no rate that could meet "less than": that one has no answer.
 */
function offered(leaf: GuardianPredicate, offer: Rate, compare: (offer: Extract<Rate, { ok: true }>) => Reading, observedAt: string, mocked: boolean): Reading {
  if (offer.ok) return compare(offer);
  const none = { ...reading('-100000', observedAt, 'FLOFI_ONCHAIN', mocked), unbounded: offer.code };
  return offer.code === NONE_QUALIFIES && predicateTruth(leaf, none) === 'FALSE' ? none : offer;
}
/** One figure of the market a deposit is in. What the provider added beside the chain's own read keeps the provider's name and age. */
function marketReading(metric: GuardianMetric, rate: Rate): Reading {
  if (!rate.ok) return rate;
  const { market, observedAt } = rate, extra = market.enrichment;
  const [figure, provided = null] = metric === 'MARKET_APY' ? [market.apy] : metric === 'MARKET_APY_BASE' ? [market.apyBase] : metric === 'MARKET_APY_REWARD' ? [market.apyReward, extra?.apyReward]
    : metric === 'MARKET_TVL_USD' ? [market.tvlUsd, extra?.tvlUsd] : metric === 'MARKET_LIQUIDITY_USD' ? [market.availableUsd ?? null] : [undefined];
  if (figure === undefined) return failed('CONDITION_METRIC_UNAVAILABLE');
  if (figure === null) return failed(metric === 'MARKET_LIQUIDITY_USD' ? 'LIQUIDITY_NOT_STATED' : 'YIELD_NOT_STATED');
  const added = extra && provided === figure ? extra : null;
  return added?.stale ? failed('YIELD_STALE') : reading(canonicalDecimal(figure), added ? added.observedAt ?? added.retrievedAt : observedAt, added ? added.source : market.source, market.mocked === true);
}
async function deposits({ owner, guardian: { scope }, now }: Input, leaves: readonly GuardianPredicate[], { sources }: Reads): Promise<GuardianObserved> {
  const read = await sources.snapshot(owner, now, 'POSITIONS');
  if (!read.ok) return nothing(read.code);
  const { snapshot } = read, one = scope.kind === 'POSITION', { protocols, networks, assets: named } = scopeNames(scope);
  const wanted = (row: SnapshotRow) => within(networks, row.network) && (!protocols.length || protocols.includes(row.protocol ?? '')) && (scope.kind === 'POSITION' ? row.positionId === scope.positionId && row.asset.key === scope.asset : !named.length || named.includes(row.asset.key));
  // A withdrawal leaves something behind (FloFi's own never takes a whole Aave deposit): less than a dollar is that, and in the one deposit its owner chose, less than a cent.
  const left = (row: SnapshotRow) => row.units !== null && UNITS.test(row.units) && !noUnits(row) && !(row.valueUsd !== null && compareDecimals(row.valueUsd, one ? ONE_CENT : ONE_DOLLAR) === -1);
  // Of all deposits, the ones in a market FloFi reads. The one its owner chose is followed whatever its market is, and says so: it was not withdrawn.
  const open = snapshot.rows.filter(row => row.kind === 'SUPPLIED' && wanted(row) && left(row)).map(row => ({ row, market: marketOfPosition(row) })).filter(item => one || item.market !== null);
  const own = await sources.rates(open.flatMap(({ market }) => market === null ? [] : [{ kind: 'MARKET' as const, id: market }]), now);
  const targets = await Promise.all(open.map(async ({ row, market }) => {
    const rate = market === null ? failed('YIELD_MARKET_NOT_FOUND') : own.get(yieldSubjectKey({ kind: 'MARKET', id: market })) ?? failed('READING_MISSING'), readings = new Map<string, Reading>();
    for (const leaf of leaves) {
      if (leaf.metric !== 'BETTER_APY' || !rate.ok) { readings.set(leaf.id, marketReading(leaf.metric, rate)); continue; }
      const offer = await highestOffer({ network: row.network, address: row.asset.address }, { networks: leaf.market?.networks ?? [], minTvlUsd: leaf.market?.minTvlUsd ?? null }, market, sources, now);
      readings.set(leaf.id, offered(leaf, offer, ({ market: best, observedAt }) => rate.market.apy === null ? failed('YIELD_NOT_STATED')
        : reading(subtractDecimals(best.apy, rate.market.apy), older(rate.observedAt, observedAt), joined(rate.market.source, best.source), Boolean(rate.market.mocked || best.mocked)), rate.observedAt, rate.market.mocked === true));
    }
    // An Aave account is one position; a Kamino obligation and a Jupiter Lend vault each are their own. A debt read as exactly zero is none.
    const backs = snapshot.rows.some(item => item.kind === 'DEBT' && item.network === row.network && protocolKey(item.protocol ?? '') === protocolKey(row.protocol ?? '') && (item.positionId === null || row.positionId === null || item.positionId === row.positionId) && !noUnits(item));
    const place = { network: row.network, protocol: row.protocol, positionId: row.positionId, asset: row.asset.key };
    return target({ key: targetKey(place), label: row.asset.symbol, ...place, symbol: row.asset.symbol, ...backs ? { backsDebt: true as const } : {} }, readings, [row]);
  }));
  // Only a lending protocol holds a deposit: a pool scan that failed says nothing about one.
  const parts = protocolParts(snapshot, now, networks.length > 0, scan => LENDING.has(scan.protocol) && within(networks, scan.network) && (!protocols.length || protocols.includes(scan.protocol)));
  return answered(scanned(parts), targets);
}

// ── Idle balances ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** What is free of one asset, and what it was taken from. Amounts are whole units of the asset; `workflows`: how many pieces of open work need part of it. */
export type IdleParts = { readonly ok: true; readonly balance: string; /** Held, and frozen by the token's issuer. */ readonly frozen: string; readonly reserve: string; readonly committed: string; readonly workflows: number;
  readonly available: string; /** The value of `available`; null when the asset has no price now (`unpriced` says why). */ readonly availableUsd: string | null; readonly unpriced: string | null; readonly observedAt: string };
const registeredAsset = ({ network, address }: AssetRef): { readonly symbol: string; readonly decimals: number } | null => address === null ? nativeAsset(network)
  : PEGS.get(`${network}:${address}`) ?? (network === 'solana' ? SOLANA_LENDING_PROFILES.flatMap(profile => profile.markets.flatMap(item => solanaLendingAssetOf(item, 'supply') ?? [])).find(item => item.mint === address) ?? null : aaveYieldProfile(network, address));
/**
 * Balance − native fee reserve − what open work needs, floored at zero, for the owner's own screen. Unknown (a closed code) when the network was not read whole, when the balance
 * is not one that moves as it is shown (a Stock Token's shares, an accruing Token-2022), or when what is needed elsewhere could not be read.
 */
export function idleParts(snapshot: PortfolioSnapshot, key: string, commitments: Commitments | null): IdleParts | Failed {
  const asset = assetOfKey(key), network = snapshot.coverage.networks.find(item => item.network === asset.network), rows = snapshot.rows.filter(row => row.kind === 'LIQUID' && row.asset.key === key);
  const decimals = rows[0]?.asset.decimals ?? registeredAsset(asset)?.decimals, reserve = asset.address === null ? nativeReserveOf(asset.network) : 0n;
  if (network?.status !== 'COMPLETE') return failed(network?.status === 'NOT_ENABLED' ? 'PORTFOLIO_NETWORK_NOT_ENABLED' : 'PORTFOLIO_NETWORK_UNAVAILABLE');
  if (decimals === undefined || !rows.length && !provedAbsent({ ...asset, symbol: '', decimals }, network.discovery)) return failed('HOLDING_NOT_FOUND');
  if (rows.some(row => row.displayUnits !== undefined)) return failed('BALANCE_NOT_SPENDABLE');
  if (rows.some(row => row.units === null || !UNITS.test(row.units))) return failed('BALANCE_UNAVAILABLE');
  if (reserve === null) return failed('NATIVE_RESERVE_UNKNOWN');
  if (!commitments?.ok) return failed(commitments ? commitments.code : 'COMMITMENTS_NOT_READ');
  const sum = (of: (row: SnapshotRow) => string | undefined) => rows.reduce((total, row) => total + BigInt(of(row) ?? '0'), 0n), balance = sum(row => row.units!), frozen = sum(row => row.frozenUnits), needed = committedTo(commitments.byAsset, key);
  const { free } = freeOf(balance, { frozen, reserved: needed.units, networkFees: reserve }), price = rows.find(row => row.price !== null)?.price ?? null, text = (units: bigint) => formatScaled(units, decimals);
  const cents = free === 0n ? 0n : price ? valueCents(free.toString(), decimals, price.usd) : null;
  return { ok: true, balance: text(balance), frozen: text(frozen), reserve: text(reserve), committed: text(needed.units), workflows: needed.workflows, available: text(free), availableUsd: cents === null ? null : centsText(cents),
    unpriced: cents === null ? rows[0]?.unpriced ?? 'NO_PRICE' : null, observedAt: network.observedAt ?? snapshot.observedAt };
}
async function idle({ owner, now }: Input, scope: WalletScope, leaves: readonly GuardianPredicate[], { sources, deps }: Reads): Promise<GuardianObserved> {
  // Always with its prices: a dollar is the least an asset must be worth to be listed, so without them dust would be listed or not by what another rule happened to ask for.
  const read = await sources.snapshot(owner, now), { commitments: reader } = deps;
  if (!read.ok) return nothing(read.code);
  const { snapshot } = read, elsewhere = [...new Set(leaves.flatMap(leaf => leaf.market?.networks ?? []))];
  const liquid = snapshot.rows.filter(row => row.kind === 'LIQUID' && row.catalog && within(scope.networks, row.network) && row.units !== null && UNITS.test(row.units) && !noUnits(row) && !(row.valueUsd !== null && compareDecimals(row.valueUsd, ONE_DOLLAR) === -1));
  const keys = scope.assets.length ? scope.assets : [...new Set(liquid.map(row => row.asset.key))].filter(key => { const asset = assetOfKey(key); return suppliableMarkets(asset, [asset.network, ...elsewhere]).length > 0; });
  // Read again by every check, never through the memo the process shares: these are one tenant's own records, and a proposal made a moment ago counts.
  const committed = !leaves.some(leaf => leaf.metric === 'AVAILABLE_BALANCE' || leaf.metric === 'AVAILABLE_USD') || !reader ? null
    : await bounded<Commitments>(() => reader(owner, now), code => ({ ok: false, code: `COMMITMENTS_${code}` }));
  const targets = await Promise.all(keys.map(async key => {
    const asset = assetOfKey(key), free = idleParts(snapshot, key, committed), readings = new Map<string, Reading>(), symbol = snapshot.rows.find(row => row.asset.key === key)?.asset.symbol ?? registeredAsset(asset)?.symbol ?? null;
    for (const leaf of leaves) readings.set(leaf.id, leaf.metric === 'AVAILABLE_BALANCE' ? free.ok ? reading(free.available, free.observedAt, PORTFOLIO_SOURCE, snapshot.mocked) : free
      : leaf.metric === 'AVAILABLE_USD' ? !free.ok ? free : free.availableUsd === null ? failed(free.unpriced ?? 'NO_PRICE') : reading(canonicalDecimal(free.availableUsd), free.observedAt, PORTFOLIO_SOURCE, snapshot.mocked)
        : leaf.metric === 'BEST_APY' ? offered(leaf, await highestOffer(asset, { networks: leaf.market?.networks ?? [], minTvlUsd: leaf.market?.minTvlUsd ?? null }, null, sources, now), rateReading, now.toISOString(), snapshot.mocked) : failed('CONDITION_METRIC_UNAVAILABLE'));
    return target(assetSubject(key, symbol), readings, snapshot.rows.filter(row => row.kind === 'LIQUID' && row.asset.key === key));
  }));
  // Only assets of the catalog are listed, and the balance read covers all of them: a search for other tokens that failed takes nothing away.
  const networks = scope.assets.length ? [...new Set(scope.assets.map(key => assetOfKey(key).network))] : scope.networks;
  return answered(scanned(networkParts(snapshot, networks, item => item.status === 'COMPLETE')), targets);
}
const rateReading = (rate: Rate): Reading => rate.ok ? reading(canonicalDecimal(rate.market.apy), rate.observedAt, rate.market.source, rate.market.mocked === true) : rate;

// ── One check ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** The part of a scope this wallet can be in, or null when that is nothing: an empty list would mean "everything". */
function ownScope(scope: Guardian['scope'], owner: Input['owner']): Guardian['scope'] | null {
  if (scope.kind === 'PORTFOLIO') return null;
  if (scope.kind === 'POSITION') return livesOn(owner, scope.network) ? scope : null;
  const networks = scope.networks.filter(network => livesOn(owner, network)), assets = scope.assets.filter(key => livesOn(owner, assetOfKey(key).network));
  return scope.networks.length && !networks.length || scope.assets.length && !assets.length ? null : { ...scope, networks, assets };
}
/** The one read of a STABLECOIN, YIELD or IDLE Guardian. It never throws: what could not be read is a code, on the comparison or on the whole check. */
export async function assetGuardian(input: Input, sources: ReadSources, deps: AssetGuardianDeps): Promise<GuardianObserved> {
  const { owner, guardian, now } = input, { type } = guardian, leaves = leavesOf(guardian.expression.root), reads = { sources, deps, now };
  try {
    const scope = ownScope(guardian.scope, owner);
    if (scope === null) return nothing('CONDITION_WALLET_NETWORK_MISMATCH');
    if (type === 'YIELD') return await deposits({ ...input, guardian: { ...guardian, scope } }, leaves, reads);
    if (scope.kind !== 'WALLET' || type !== 'STABLECOIN' && type !== 'IDLE') return nothing('GUARDIAN_SCOPE_INVALID');
    return await (type === 'STABLECOIN' ? stablecoins : idle)(input, scope, leaves, reads);
  } catch { return nothing('READING_FAILED'); }
}
