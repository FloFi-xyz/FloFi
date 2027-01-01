// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (B02, B05): the one yield read behind Chat, Telegram, MCP and the automation worker (`YieldReadPort`). It joins what FloFi reads on
 * chain itself with what the external provider lists, when the owner has enabled one.
 *
 *  - On chain (source FLOFI_ONCHAIN, always): every registered Aave V3 reserve on Ethereum, Base and Arbitrum One, and the registered Kamino Lend and Jupiter Lend Earn
 *    markets, through the shared readers every other surface uses. A reserve that takes no deposit now is CLOSED_NOW with the live reason, never dropped or "executable".
 *  - Provider (source DEFILLAMA, off by default): every other market of FloFi's networks. When one of its rows is proved to be a market read on chain, the two are one
 *    row: the chain's rate stays the rate, the provider's own figures are kept apart in `enrichment`, and both sources and times are named.
 *  - Each source fails alone. A market whose chain read failed is not replaced by the provider's figure under the same id: it is absent, and the source status says why.
 *    CLOSED_NOW is said only of a market whose closure was read; a registered market that was not read, or whose rate was not, makes its source PARTIAL.
 *  - One verdict per market, whichever id and method asked: a provider's row FloFi could act on is closed when the market is closed live, or when this deployment does not
 *    serve it (`standing`).
 *  - Rates are percent APY. A Solana protocol's APR becomes an APY with the repository's own conversion (`solanaLendingApyBps`); Aave's is compounded by its reader.
 *  - Nothing here names a wallet, prepares a step or recommends a market. It reaches no Next.js request, so the worker loads it on plain Node.
 */
import { SOLANA_LENDING_PROFILES, solanaLendingAssetOf, uniswapCatalogDeployment } from '@defi-workflow-engine/action-registry';
import { AUTOMATION_AAVE_MARKETS } from '../domain/automation-markets.ts';
import { solanaLendingApyBps, type AaveMarketCatalog, type AaveReserveStatus, type SolanaLendingMarketsRead, type SolanaLendingMarketView } from '@defi-workflow-engine/reference-compiler';
import { SOLANA_LENDING_PROTOCOLS, type SolanaLendingProtocol } from '@defi-workflow-engine/workflow-contracts';
import { networkCatalogsVersion, OFFICIAL_CATALOG_CHAINS, officialCatalogLoaded } from '../domain/asset-catalogs.ts';
import { networkIdentity } from '../domain/network-registry.ts';
import { centsText, valueCents } from '../domain/portfolio-intelligence.ts';
import { canonicalStablecoin } from '../domain/price-assets.ts';
import { aaveSupplyExecution, aaveYieldProfile, collateralOnly, identifyYieldRows, marketOfProviderRow, solanaSupplyExecution, solanaYieldMarket, yieldTokenOf,
  type YieldIdentity } from '../domain/yield-execution.ts';
import { aaveYieldId, decimalFromNumber, HISTORY_POINTS_MAX, parseYieldMarketId, selectYieldMarkets, solanaLendingYieldId, subtractDecimals, unusualApy, type ProviderYieldRow,
  type YieldCategory, type YieldEnrichment, type YieldExecution, type YieldMarket, type YieldQuery, type YieldReadPort, type YieldSourcePart, type YieldSourceStatus } from '../domain/yield-market.ts';
import { aaveMarketReserves, type AaveMarketReservesResult } from './aave-market-reads.ts';
import { strategyCatalogPreparer } from './authoring-catalogs.ts';
import { catalogNetworkOfChain, localCatalogNetworkMode } from './catalog-networks.ts';
import { createDefiLlamaYields, type YieldProvider, type YieldProviderEvent, type YieldProviderHealth, type YieldProviderRead } from './defillama-yields.ts';
import { isHostedDeployment } from './deployment.ts';
import { cloudFlow } from './flow-runtime.ts';
import { solanaLendingMarketsRead } from './solana-lending-reads.ts';

type Env = Readonly<Record<string, string | undefined>>;
/**
 * A chain read is shared this long, so many questions and rules cost one read; a failed one is tried again sooner. The budget stays under the 8 s a chat tool has, so
 * a slow market is reported missing instead of failing the whole answer (the Solana reader goes on and has its answer cached for the next question).
 */
const FRESH_MS = 30_000, FAILED_MS = 5_000, READ_BUDGET_MS = 7_000;
const CATALOG_WAIT_MS = 2_500, CATALOG_RETRY_MS = 10 * 60_000;
const CODE = /^[A-Z][A-Z0-9_]{2,80}$/, UNITS = /^(?:0|[1-9][0-9]{0,77})$/;
const DISABLED = /NOT_ENABLED|NETWORK_UNAVAILABLE|RUNTIME_NOT_CONFIGURED|FLOW_NOT_FOUND/;

// ── Chain reads as markets ──────────────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * Registry labels of the reserves that hold a peg of one currency (dollar or euro), as the Aave address book names them. A token that accrues inside its own price
 * (sUSDe, sDAI, syrupUSDC) is not one, and a principal token is not one. A label missing here is unknown, never "not a stablecoin".
 */
const STABLE_LABELS: ReadonlySet<string> = new Set(['USDC', 'USDC.e', 'USDbC', 'USDT', 'DAI', 'USDS', 'GHO', 'LUSD', 'FRAX', 'PYUSD', 'crvUSD', 'RLUSD', 'USDe', 'USDtb', 'USDG', 'mUSD', 'MAI', 'EURC', 'EURS']);
/** Base units at an oracle price, in USD; null when either was not read. */
const usdOf = (units: string | null, decimals: number, price: string | null): string | null => {
  if (units === null || price === null || !UNITS.test(units)) return null;
  const cents = valueCents(units, decimals, price);
  return cents === null ? null : centsText(cents);
};
/** Aave's oracle price is an integer with 8 decimals; 0 means the oracle did not answer. */
const oraclePrice = (value: string): string | null => UNITS.test(value) && value !== '0' ? `${value.padStart(9, '0').slice(0, -8)}.${value.padStart(9, '0').slice(-8)}` : null;
/** What a reserve still takes under its cap, which Aave states in whole units of the asset and compares with all that is supplied (`supply.ts` SUPPLY_CAP_EXCEEDED). Nothing where it has none. */
const roomOf = ({ supplyCap, supplied, decimals }: AaveReserveStatus): Pick<YieldMarket, 'depositRoom'> => { if (!UNITS.test(supplyCap) || !UNITS.test(supplied) || supplyCap === '0') return {}; const room = BigInt(supplyCap) * 10n ** BigInt(decimals) - BigInt(supplied); return { depositRoom: (room > 0n ? room : 0n).toString() }; };
/** The market's figures of one registered Aave reserve; null when its read was incomplete, because its zeros are then unknown and not values. */
function aaveMarket(catalog: AaveMarketCatalog, reserve: AaveReserveStatus, network: string): YieldMarket | null {
  if (reserve.complete === false) return null;
  const profile = aaveYieldProfile(network, reserve.asset);
  if (!profile || profile.symbol !== reserve.symbol || profile.decimals !== reserve.decimals) return null;
  // A reserve the chain no longer lists, or lists with another identity, has no figures FloFi can vouch for.
  const proved = reserve.listed && reserve.verified, reason = reserve.supply.reason ?? (reserve.supply.available ? null : 'RESERVE_UNAVAILABLE');
  const apy = proved ? decimalFromNumber(reserve.supplyApyPercent) : null, tvlUsd = proved ? usdOf(reserve.supplied, reserve.decimals, oraclePrice(reserve.price)) : null;
  const execution: YieldExecution = reason ? { kind: 'CLOSED_NOW', reason } : proved ? aaveSupplyExecution(network, reserve.asset) : { kind: 'CLOSED_NOW', reason: 'RESERVE_IDENTITY_MISMATCH' };
  return { id: aaveYieldId(network, reserve.asset), source: 'FLOFI_ONCHAIN', providerId: null, protocol: 'aave-v3', protocolName: 'Aave V3', network, symbol: profile.symbol,
    tokens: [yieldTokenOf(network, reserve.asset)], address: profile.pool, category: 'LENDING', note: null, apy, apyBase: apy, apyReward: null,
    borrowApy: proved && reserve.borrowingEnabled ? decimalFromNumber(reserve.borrowApyPercent) : null, apyMean30d: null, tvlUsd, tvlBasis: tvlUsd === null ? null : 'SUPPLIED',
    // A paused reserve lets nobody take anything out, whatever it holds.
    ...proved ? roomOf(reserve) : {}, availableUsd: !proved ? null : reserve.paused || !reserve.active ? '0.00' : usdOf(reserve.availableLiquidity, reserve.decimals, oraclePrice(reserve.price)),
    stablecoin: STABLE_LABELS.has(profile.symbol) ? true : null, outlier: unusualApy(apy, null), observedAt: catalog.observedAt, retrievedAt: catalog.observedAt, execution, ilRisk: false,
    ...catalog.provenance === 'MOCKED' ? { mocked: true } : {} };
}
const percentOfBps = (bps: number | null): string | null => bps === null ? null : decimalFromNumber(bps / 100);
/**
 * The readers' notes that prove a market is closed: the state of an account that was read and matched its pins. Any other reason a view is not ACTIVE (unreadable, another
 * identity, an RPC failure) is a read that failed, and says nothing about the market.
 */
const SOLANA_CLOSED: Readonly<Record<string, string>> = Object.freeze({ RESERVE_NOT_ACTIVE: 'RESERVE_NOT_ACTIVE', MARKET_EMERGENCY_MODE: 'MARKET_EMERGENCY_MODE', JUPITER_LEND_MARKET_PAUSED: 'MARKET_PAUSED' });
/** One registered Kamino reserve or Jupiter Lend Earn market; null when it was not read. A Borrow vault is not a yield offer and has no market here. */
function solanaMarket(view: SolanaLendingMarketView, prices: ReadonlyMap<string, string>): YieldMarket | null {
  const found = solanaYieldMarket(view.marketId), asset = found ? solanaLendingAssetOf(found.market, 'supply') : null;
  if (!found || !asset || found.profile.protocol !== view.protocol || view.asset.mint !== asset.mint || view.asset.decimals !== asset.decimals) return null;
  const shut = view.status === 'ACTIVE' ? null : view.notes.flatMap(note => Object.hasOwn(SOLANA_CLOSED, note) ? [SOLANA_CLOSED[note]!] : [])[0] ?? null;
  if (view.status !== 'ACTIVE' && !shut) return null;
  const apyBase = percentOfBps(solanaLendingApyBps(view.supplyAprBps));
  // Jupiter Lend pays its rewards through the same share price as the base rate, so the total compounds the sum. Kamino's farms are not read, so nothing is said of them.
  const rewarded = view.incentives === 'INCLUDED_SEPARATELY' && view.rewardsAprBps !== null && view.supplyAprBps !== null;
  const apy = rewarded ? percentOfBps(solanaLendingApyBps(view.supplyAprBps! + view.rewardsAprBps!)) : apyBase;
  const tvlUsd = usdOf(view.totalSupply, asset.decimals, prices.get(asset.mint) ?? null);
  const closed = shut ?? (!view.operations.includes('supply') ? 'OPERATION_UNSUPPORTED' : view.depositCapRemaining === '0' ? 'SUPPLY_CAP_REACHED' : null);
  return { id: solanaLendingYieldId(view.marketId), source: 'FLOFI_ONCHAIN', providerId: null, protocol: view.protocol, protocolName: view.providerLabel, network: 'solana', symbol: asset.symbol,
    tokens: [yieldTokenOf('solana', asset.mint)], address: found.market.address, category: 'LENDING', note: found.market.product === 'JUPITER_EARN' ? 'Earn' : 'Main Market', apy, apyBase,
    apyReward: rewarded ? subtractDecimals(apy, apyBase) : view.incentives === 'NONE' ? '0' : null, borrowApy: percentOfBps(solanaLendingApyBps(view.borrowAprBps)), apyMean30d: null,
    tvlUsd, tvlBasis: tvlUsd === null ? null : 'SUPPLIED', availableUsd: usdOf(view.availableLiquidity, asset.decimals, prices.get(asset.mint) ?? null),
    stablecoin: canonicalStablecoin(networkIdentity('solana')!.chain, asset.mint, asset.decimals) !== null, outlier: unusualApy(apy, null), observedAt: view.observedAt, retrievedAt: view.observedAt,
    ...view.depositCapRemaining !== null && UNITS.test(view.depositCapRemaining) ? { depositRoom: view.depositCapRemaining } : {},
    execution: closed ? { kind: 'CLOSED_NOW', reason: closed } : solanaSupplyExecution(view.marketId), ilRisk: false, ...view.provenance === 'MOCKED' ? { mocked: true } : {} };
}
type Group = { readonly part: YieldSourcePart; readonly markets: readonly YieldMarket[] };
/**
 * One group from what was read of each market FloFi registers in it (null: not read). It is whole only when every one was read, with a rate unless it is closed: "the best
 * market" is the best of all of them, and one that is missing may be it.
 */
function groupOf(protocol: string, network: string, read: readonly (YieldMarket | null)[], code: string, refusal: string | null = null): Group {
  const markets = read.filter(market => market !== null), whole = refusal === null && markets.length === read.length && markets.every(market => market.apy !== null || market.execution.kind === 'CLOSED_NOW');
  if (!markets.length) return refused(protocol, network, refusal ?? code);
  return { markets, part: { protocol, network, status: whole ? 'OK' : 'PARTIAL', code: whole ? null : refusal ?? code, observedAt: markets.map(market => market.observedAt!).sort()[0]! } };
}
const refused = (protocol: string, network: string, code: string): Group => ({ markets: [],
  part: { protocol, network, status: DISABLED.test(code) ? 'DISABLED' : 'UNAVAILABLE', code: CODE.test(code) ? code : 'YIELD_READ_FAILED', observedAt: null } });

/** The protocols whose liquidity FloFi can enter (`identifyYieldRow`). */
export type LiquidityProtocol = 'uniswap-v3' | 'orca-dex';
export type YieldServiceDeps = {
  readonly aave: (chain: string, signal: AbortSignal) => Promise<AaveMarketReservesResult>;
  readonly solana: (protocols: readonly SolanaLendingProtocol[]) => Promise<SolanaLendingMarketsRead>;
  readonly provider: YieldProvider;
  /** Whether this deployment prepares liquidity steps of a protocol on a network. Rejects when that could not be read. Asked only while the provider is on. */
  readonly liquidity: (protocol: LiquidityProtocol, network: string) => Promise<boolean>;
  /**
   * Loads the official asset catalogs of these networks into this process, as authoring does. Which Uniswap pools FloFi can enter is decided from them: without one,
   * only the pinned pairs are recognized and every other pool stays research. Asked only while the provider is on. */ readonly prepareCatalogs?: (networks: readonly string[]) => Promise<unknown>;
  /** A hosted deployment never shows the loopback harness's figures. */ readonly hosted?: boolean;
  readonly now?: () => number;
  readonly budgetMs?: number;
};
export type YieldService = YieldReadPort & { /** The provider's state for an operator: closed values and counts only. */ readonly health: () => YieldProviderHealth };
const AAVE = AUTOMATION_AAVE_MARKETS.map(market => ({ chain: market.chain, network: networkIdentity(market.chain)!.key, reserves: market.reserves.map(reserve => reserve.asset) }));
/** The registered Solana markets a deposit earns in, by protocol. */
const SOLANA_MARKETS: ReadonlyMap<string, readonly string[]> = new Map(SOLANA_LENDING_PROFILES.map(profile => [profile.protocol, profile.markets.filter(market => solanaYieldMarket(market.id)).map(market => market.id)]));
/** The official catalogs that decide which pools FloFi can enter: of the networks with certified liquidity. */
const POOL_CATALOG_CHAINS = OFFICIAL_CATALOG_CHAINS.filter(chain => uniswapCatalogDeployment(chain) !== null);
const LIQUIDITY: readonly { readonly protocol: LiquidityProtocol; readonly network: string }[] = [...POOL_CATALOG_CHAINS.map(chain => ({ protocol: 'uniswap-v3' as const, network: networkIdentity(chain)!.key })),
  { protocol: 'orca-dex', network: 'solana' }];
/** `work`, or what `late` says once `ms` have passed. */
async function within<T>(work: Promise<T>, ms: number, late: () => T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([work, new Promise<T>(resolve => { timer = setTimeout(() => { resolve(late()); }, Math.max(ms, 0)); })]); } finally { clearTimeout(timer); }
}

export function createYieldService({ aave, solana, provider, liquidity, prepareCatalogs, hosted = false, now = Date.now, budgetMs = READ_BUDGET_MS }: YieldServiceDeps): YieldService {
  const held = new Map<string, { read: Promise<readonly Group[]>; until: number }>();
  /** One shared read per key, answering for the groups it covers. A read that fails or outlives its budget makes them unavailable; it never rejects. */
  function shared(key: string, covers: readonly (readonly [protocol: string, network: string])[], read: (signal: AbortSignal) => Promise<readonly Group[]>): Promise<readonly Group[]> {
    const existing = held.get(key);
    if (existing && now() < existing.until) return existing.read;
    const stop = new AbortController(), all = (code: string) => covers.map(([protocol, network]) => refused(protocol, network, code));
    const entry = { until: Number.POSITIVE_INFINITY, read: within(read(stop.signal), budgetMs, () => all('YIELD_READ_TIMEOUT')).catch((cause: unknown) => all(cause instanceof Error ? cause.message : '')).then(groups => {
      stop.abort();
      entry.until = now() + (groups.every(item => item.part.status === 'OK' || item.part.status === 'DISABLED') ? FRESH_MS : FAILED_MS);
      return groups;
    }) };
    held.set(key, entry);
    return entry.read;
  }
  const aaveGroups = ({ chain, network, reserves }: (typeof AAVE)[number]) => shared(`aave:${network}`, [['aave-v3', network]], async signal => {
    const result = await aave(chain, signal);
    if (!result.ok) return [refused('aave-v3', network, result.code)];
    const catalog = result.value;
    if (catalog.chain !== chain || !catalog.provenance || hosted && catalog.provenance === 'MOCKED') return [refused('aave-v3', network, 'YIELD_READ_INVALID')];
    const read = new Map(catalog.reserves.map(reserve => [reserve.asset.toLowerCase(), aaveMarket(catalog, reserve, network)]));
    return [groupOf('aave-v3', network, reserves.map(asset => read.get(asset.toLowerCase()) ?? null), 'RESERVES_NOT_READ')];
  });
  /**
   * Both Solana protocols in one read (each has its own cache and fails alone inside it), because Jupiter Lend states no dollar price: its deposits are valued at the
   * price Kamino's oracle gave the same mint in this read, and stay unvalued without one.
   */
  const solanaGroups = () => shared('solana', SOLANA_LENDING_PROTOCOLS.map(protocol => [protocol, 'solana'] as const), async () => {
    // A cloud answer is data: a view without its asset or its notes was not read.
    const read = await solana(SOLANA_LENDING_PROTOCOLS), views = read.markets.filter(view => !(hosted && view.provenance === 'MOCKED') && view.asset && Array.isArray(view.notes) && Array.isArray(view.operations));
    const prices = new Map(views.flatMap(view => view.price !== null && view.priceQuote === 'USD' ? [[view.asset.mint, view.price] as const] : []));
    return SOLANA_LENDING_PROTOCOLS.map(protocol => groupOf(protocol, 'solana', (SOLANA_MARKETS.get(protocol) ?? []).map(id => { const view = views.find(item => item.marketId === id); return view ? solanaMarket(view, prices) : null; }),
      'MARKETS_NOT_READ', read.unavailable.find(item => item.protocol === protocol)?.reason ?? null));
  });
  /** The chain groups a question can concern, all read at once, for at most `ms`. */
  async function chainGroups(wants: (protocol: string, network: string) => boolean, ms = budgetMs): Promise<readonly Group[]> {
    const unread = (protocol: string, network: string) => refused(protocol, network, 'YIELD_READ_TIMEOUT');
    const read = await Promise.all([...AAVE.filter(item => wants('aave-v3', item.network)).map(item => within(aaveGroups(item), ms, () => [unread('aave-v3', item.network)])),
      ...SOLANA_LENDING_PROTOCOLS.some(protocol => wants(protocol, 'solana')) ? [within(solanaGroups(), ms, () => SOLANA_LENDING_PROTOCOLS.map(protocol => unread(protocol, 'solana')))] : []]);
    return read.flat().filter(item => wants(item.part.protocol, item.part.network));
  }
  /** Whether this deployment serves the liquidity a question can concern. With the provider off there is no such market, and nothing is asked. */
  async function liquidityGates(wants: (protocol: string, network: string) => boolean, ms = budgetMs): Promise<readonly Group[]> {
    if (provider.mode === 'off') return [];
    return (await Promise.all(LIQUIDITY.filter(item => wants(item.protocol, item.network)).map(({ protocol, network }) => within(shared(`gate:${protocol}:${network}`, [[protocol, network]], async () => {
      const served = await liquidity(protocol, network);
      return [{ markets: [], part: { protocol, network, status: served ? 'OK' : 'DISABLED', code: served ? null : 'DEPLOYMENT_DISABLED', observedAt: null } }];
    }), ms, () => [refused(protocol, network, 'YIELD_READ_TIMEOUT')])))).flat();
  }
  /**
   * A provider's row as this deployment stands: one FloFi can act on is closed when its own market is closed live, or when the deployment does not serve it. A lending market whose
   * chain read failed keeps the registry's verdict (its source says so, and Simulate reads it again); liquidity whose gate could not be read is not offered.
   */
  function standing(market: YieldMarket, own: string | null, groups: readonly Group[]): YieldMarket {
    if (market.execution.kind !== 'EXECUTABLE') return market;
    const group = groups.find(item => item.part.protocol === market.protocol && item.part.network === market.network), live = own ? group?.markets.find(item => item.id === own)?.execution : undefined;
    const reason = group?.part.status === 'DISABLED' ? 'DEPLOYMENT_DISABLED' : live?.kind === 'CLOSED_NOW' ? live.reason
      : market.execution.action === 'liquidity' && group?.part.status !== 'OK' ? 'DEPLOYMENT_NOT_READ' : null;
    return reason ? { ...market, execution: { kind: 'CLOSED_NOW', reason } } : market;
  }
  function chainStatus(groups: readonly Group[]): YieldSourceStatus {
    const parts = groups.map(item => item.part), served = parts.filter(part => part.status !== 'DISABLED'), failed = served.filter(part => part.status !== 'OK');
    // A market this deployment does not serve is not a failure of the ones it does.
    const status = !parts.length ? 'OK' : !served.length ? 'DISABLED' : served.every(part => part.status === 'UNAVAILABLE') ? 'UNAVAILABLE' : failed.length ? 'PARTIAL' : 'OK';
    const times = parts.flatMap(part => part.observedAt ?? []).sort();
    return { source: 'FLOFI_ONCHAIN', status, code: (failed[0] ?? (served.length ? null : parts[0]))?.code ?? null, retrievedAt: times[0] ?? null, parts };
  }

  // ── The provider's list, identified once per answer and per asset catalog ─────────────────────────────────────────────────────────
  type Listed = { readonly markets: ReadonlyMap<string, YieldMarket>; /** Provider pool of each market FloFi reads itself, and back. */ readonly poolOf: ReadonlyMap<string, string>;
    readonly marketOf: ReadonlyMap<string, string> };
  let listed: { readonly rows: readonly ProviderYieldRow[]; readonly catalogs: number; readonly value: Listed } | null = null;
  function list(rows: readonly ProviderYieldRow[], retrievedAt: string): Listed {
    const catalogs = networkCatalogsVersion();
    if (listed?.rows === rows && listed.catalogs === catalogs) return listed.value;
    const identities: ReadonlyMap<string, YieldIdentity> = identifyYieldRows(rows), offers = rows.filter(row => !collateralOnly(row));
    const proved = offers.flatMap(row => { const { id } = identities.get(row.pool)!; return id ? [[id, row.pool] as const] : []; });
    const value: Listed = { markets: new Map(offers.map(row => [row.pool, marketOfProviderRow(row, identities.get(row.pool)!, retrievedAt)])), poolOf: new Map(proved),
      marketOf: new Map(proved.map(([id, pool]) => [pool, id])) };
    listed = { rows, catalogs, value };
    return value;
  }
  let preparing: Promise<unknown> | null = null, prepareAgain = 0;
  /** The provider's list once the catalogs that decide on its pools were asked for: one attempt every ten minutes, and a slow one does not hold the answer. */
  async function providerRows(): Promise<YieldProviderRead<readonly ProviderYieldRow[]>> {
    const missing = provider.mode === 'off' || !prepareCatalogs ? [] : POOL_CATALOG_CHAINS.filter(chain => !officialCatalogLoaded(chain)).map(chain => networkIdentity(chain)!.key);
    if (missing.length && !preparing && now() >= prepareAgain) {
      prepareAgain = now() + CATALOG_RETRY_MS;
      preparing = prepareCatalogs!(missing).catch(() => undefined).finally(() => { preparing = null; });
    }
    const [read] = await Promise.all([provider.pools(), preparing && within(preparing, CATALOG_WAIT_MS, () => undefined)]);
    return read;
  }
  const providerStatus = (read: YieldProviderRead<unknown>): YieldSourceStatus => ({ source: 'DEFILLAMA', status: read.kind === 'OK' ? read.stale ? 'STALE' : 'OK' : read.kind,
    code: read.reason, retrievedAt: read.kind === 'OK' ? read.retrievedAt : null });
  /** The chain's market with the provider's reading of the same one beside it. The chain's rate is never changed. */
  function enriched(market: YieldMarket, listedMarkets: Listed | null, stale: boolean): YieldMarket {
    const pool = listedMarkets?.poolOf.get(market.id), other = pool ? listedMarkets!.markets.get(pool) : undefined;
    if (!other || !pool) return market;
    const enrichment: YieldEnrichment = { source: 'DEFILLAMA', providerId: pool, apy: other.apy, apyReward: other.apyReward, apyMean30d: other.apyMean30d, tvlUsd: other.tvlUsd, tvlBasis: other.tvlBasis,
      observedAt: other.observedAt, retrievedAt: other.retrievedAt, stale };
    return { ...market, providerId: pool, apyReward: market.apyReward ?? other.apyReward, apyMean30d: other.apyMean30d, stablecoin: market.stablecoin ?? other.stablecoin,
      ...market.tvlUsd === null ? { tvlUsd: other.tvlUsd, tvlBasis: other.tvlBasis } : {}, outlier: unusualApy(market.apy, other.apyMean30d), enrichment };
  }

  return {
    async markets(query: YieldQuery) {
      const wants = (category: YieldCategory) => (protocol: string, network: string) => (!query.networks?.length || query.networks.includes(network)) && (!query.asset?.network || query.asset.network === network)
        && (!query.categories?.length || query.categories.includes(category)) && (!query.protocols?.length || query.protocols.includes(protocol));
      const [groups, gates, read] = await Promise.all([chainGroups(wants('LENDING')), liquidityGates(wants('LIQUIDITY')), providerRows()]);
      const from = read.kind === 'OK' ? list(read.data, read.retrievedAt) : null, stale = read.kind === 'OK' && read.stale;
      const onchain = groups.flatMap(item => item.markets).map(market => enriched(market, from, stale)), claimed = new Set(onchain.flatMap(market => market.providerId ?? []));
      const rest = from ? [...from.markets.values()].filter(market => !claimed.has(market.providerId!)).map(market => standing(market, from.marketOf.get(market.providerId!) ?? null, [...groups, ...gates])) : [];
      return { ...selectYieldMarkets([...onchain, ...rest], query), sources: [chainStatus(groups), providerStatus(read)], observedAt: new Date(now()).toISOString() };
    },
    async byId(ids) {
      const wanted = [...new Set(ids)], refs = wanted.map(id => ({ id, ref: parseYieldMarketId(id) })), pools = refs.flatMap(({ ref }) => ref?.kind === 'PROVIDER' ? [ref.pool] : []), began = now();
      if (pools.length) provider.watch(pools);
      /** The chain groups of the asked markets, and of the asked pools the list proves to be such a market under its provider's name. */
      const live = (from: Listed | null | undefined, ms?: number) => {
        const asked = new Set([...wanted, ...pools.flatMap(pool => from?.marketOf.get(pool) ?? [])].flatMap(id => {
          const ref = parseYieldMarketId(id), protocol = ref?.kind === 'SOLANA_LENDING' ? solanaYieldMarket(ref.marketId)?.profile.protocol : null;
          return ref?.kind === 'AAVE' ? [`aave-v3:${ref.network}`] : protocol ? [`${protocol}:solana`] : [];
        }));
        return chainGroups((protocol, network) => asked.has(`${protocol}:${network}`), ms);
      };
      // Asked for now with what the last list said; the list itself can only add to it, and then in what is left of the budget.
      void live(listed?.value);
      const read = await providerRows(), from = read.kind === 'OK' ? list(read.data, read.retrievedAt) : null, stale = read.kind === 'OK' && read.stale;
      const entered = pools.flatMap(pool => { const market = from?.markets.get(pool); return market?.execution.kind === 'EXECUTABLE' && market.execution.action === 'liquidity' ? [`${market.protocol}:${market.network}`] : []; });
      const left = budgetMs - (now() - began), [groups, gates] = await Promise.all([live(from, left), liquidityGates((protocol, network) => entered.includes(`${protocol}:${network}`), left)]);
      const onchain = new Map(groups.flatMap(item => item.markets).map(market => [market.id, enriched(market, from, stale)]));
      const markets = refs.flatMap(({ id, ref }) => {
        if (ref?.kind !== 'PROVIDER') return onchain.get(id) ?? [];
        // A provider's id keeps meaning the provider's figures; what FloFi can do with the market is the same under either id.
        const market = from?.markets.get(ref.pool);
        return market ? standing(market, from!.marketOf.get(ref.pool) ?? null, [...groups, ...gates]) : [];
      });
      return { markets, total: markets.length, sources: [...groups.length ? [chainStatus(groups)] : [], providerStatus(read)], observedAt: new Date(now()).toISOString() };
    },
    async history(id, days) {
      const ref = parseYieldMarketId(id);
      if (!ref || ref.kind === 'AAVE' && !aaveYieldProfile(ref.network, ref.asset) || ref.kind === 'SOLANA_LENDING' && !solanaYieldMarket(ref.marketId)) return { ok: false, code: 'MARKET_UNKNOWN' };
      const read = await provider.pools();
      if (read.kind === 'DISABLED') return { ok: false, code: 'SOURCE_DISABLED' };
      if (read.kind === 'UNAVAILABLE') return { ok: false, code: 'SOURCE_UNAVAILABLE' };
      const from = list(read.data, read.retrievedAt), pool = ref.kind === 'PROVIDER' ? from.markets.has(ref.pool) ? ref.pool : null : from.poolOf.get(id) ?? null;
      // A pool the list does not hold is never asked for: an id somebody made up starts no request.
      if (!pool) return { ok: false, code: ref.kind === 'PROVIDER' ? 'MARKET_UNKNOWN' : 'HISTORY_UNAVAILABLE' };
      const chart = await provider.chart(pool);
      if (chart.kind !== 'OK') return { ok: false, code: chart.kind === 'DISABLED' ? 'SOURCE_DISABLED' : 'SOURCE_UNAVAILABLE' };
      const wanted = Number.isFinite(days) ? Math.min(Math.max(Math.trunc(days), 1), HISTORY_POINTS_MAX) : 30, since = new Date(now() - wanted * 86_400_000).toISOString();
      const points = chart.data.filter(point => point.at >= since);
      return points.length ? { ok: true, market: id, source: 'DEFILLAMA', points, retrievedAt: chart.retrievedAt, stale: chart.stale } : { ok: false, code: 'HISTORY_UNAVAILABLE' };
    },
    health: provider.health,
  };
}

/** One line per provider request, closed fields only (`YieldProviderEvent`), in the deployment's structured log. */
function reportProvider(event: YieldProviderEvent): void {
  void import('@defi-workflow-engine/cloud-runtime').then(({ createLogger }) => {
    const { durationMs, ...fields } = event, log = createLogger({ service: 'flofi-yields' });
    log[event.outcome === 'FAILED' ? 'warn' : 'info']('yield.provider_read', { ...fields, duration_ms: durationMs });
  }).catch(() => undefined);
}
/**
 * Whether this deployment prepares liquidity steps of a protocol on a network: the gate of the very flow that would simulate them, as the liquidity actions read it. A runtime
 * that did not answer rejects: that is not "off".
 */
async function servesLiquidity(env: Env, protocol: LiquidityProtocol, network: string): Promise<boolean> {
  const catalog = protocol === 'uniswap-v3' ? catalogNetworkOfChain(networkIdentity(network)?.chain) : null;
  if (protocol === 'uniswap-v3' && !catalog) return false;
  const answer = await cloudFlow<unknown>(catalog?.flows.liquidity ?? 'orca-liquidity-mainnet', 'mode', [], { env, timeoutMs: READ_BUDGET_MS, maxAttempts: 1 });
  if (answer && !answer.ok) { if (DISABLED.test(answer.code)) return false; throw new Error(answer.code); }
  const mode = answer ? answer.value : catalog ? localCatalogNetworkMode(catalog, env) : env.GRYLOO_ORCA_MAINNET_HARNESS === 'MOCKED_LOOPBACK_ONLY' ? 'harness' : env.GRYLOO_ORCA_MAINNET === 'live' ? 'live' : 'off';
  return mode === 'live' || mode === 'harness' && !isHostedDeployment(env);
}
const services = new WeakMap<object, YieldService>();
/** The yield read of a deployment: one instance per environment object, so every surface and every check shares its cache. Only the process's own environment uses the process-wide list. */
export function yieldService(env: Env = process.env): YieldService {
  const own = env === process.env, existing = services.get(env);
  if (existing) return existing;
  const service = createYieldService({ aave: (chain, signal) => aaveMarketReserves(chain, null, { env, signal }), solana: protocols => solanaLendingMarketsRead(env, protocols),
    provider: createDefiLlamaYields({ env, report: reportProvider, ...own ? {} : { store: new Map() } }), hosted: isHostedDeployment(env),
    liquidity: (protocol, network) => servesLiquidity(env, protocol, network),
    prepareCatalogs: networks => strategyCatalogPreparer(env)({ version: 2, steps: networks.map(network => ({ network })) }) });
  services.set(env, service);
  return service;
}
