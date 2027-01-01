// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001 (Dashboard): the connected Solana wallet's Kamino Lend and Jupiter Lend positions as Dashboard scans
 * (one per protocol), including positions opened outside FloFi. Read ONLY through the shared server reads (`solanaLendingPositionsRead` for the
 * positions, `solanaLendingMarketsRead` for the current rates): their flow gates, transports, 10 s budget (inside the Dashboard's 12 s) and 30 s / 5 s cache — the Dashboard,
 * card pickers and Chat never discover the same positions twice. Read-only: nothing here simulates, signs or sends.
 *
 * Nothing is invented: an unread amount, rate or risk value is null ("Unavailable"), never zero; a partial discovery is PARTIAL with its closed
 * notices (e.g. `KAMINO_LEND_DISCOVERY_VANILLA_IDS_ONLY`, a vault discovery the RPC refused); a disabled flow is NETWORK_UNAVAILABLE; a MOCKED
 * read is labelled MOCKED and never served on a hosted deployment. Risk stays protocol-native (never an Aave health factor), and the protocol's
 * oracle values are kept apart from the Chainlink valuation the Dashboard attaches to live scans.
 *
 * BUILD-FLOFI-POSITION-GUARDIAN-001: two things that used to look like calm. A vault position Jupiter Lend liquidated has no amounts anybody can state, so it is not among the
 * positions, and the scan names it (`liquidated`). And Kamino computes a loan's risk from prices kept in its reserves: one older than the reserve itself allows is an old
 * figure, so what rests on it is null with its reason, never shown as the risk now.
 */
import { JUPITER_LEND_MAINNET, KAMINO_LEND_MAINNET, KAMINO_MAIN_MARKET, SOLANA_MAINNET_TOKENS, type JupiterEarnMarket, type JupiterVaultMarket } from '@defi-workflow-engine/action-registry';
import { solanaLendingFullRepayCeiling, type KaminoObligationRewards, type JupiterEarnPositionView, type JupiterVaultPositionView, type KaminoObligationView, type SolanaLendingDiscoveredPosition,
  type SolanaLendingMarketsRead, type SolanaLendingMarketView } from '@defi-workflow-engine/reference-compiler';
import type { SolanaLendingProtocol } from '@defi-workflow-engine/workflow-contracts';
import type { DefiPosition, PositionAsset, PositionRewards, PositionScan, PositionScanNotice } from '../domain/defi-positions.ts';
import { lendingPositionKey, type LendingPositionAmount, type LendingPositionIdentifier, type LendingPositionReadOnly, type LendingPositionValue,
  type LendingPositionView } from '../domain/solana-lending-positions.ts';
import { kaminoAccountsRead } from '../domain/kamino-account.ts';
import { forgetWalletPositions } from './defi-positions-cache.ts';
import { isHostedDeployment } from './deployment.ts';
import { SOLANA_LENDING_DEPLOYMENT } from './solana-lending-deployment.ts';
import { forgetSolanaLendingReadsAfter, solanaLendingMarketsRead, solanaLendingPositionsRead, type SolanaLendingPositionsDiscovery } from './solana-lending-reads.ts';

type Env = Readonly<Record<string, string | undefined>>;
export const SOLANA_LENDING_POSITION_PROTOCOLS: readonly SolanaLendingProtocol[] = Object.freeze(['kamino-lend', 'jupiter-lend']);
/** The Dashboard scan identity of each protocol (one scan per protocol and network, so the panel key `${chain}:${protocol}` stays unique). */
export const SOLANA_LENDING_POSITION_SETUP: Readonly<Record<SolanaLendingProtocol, Pick<PositionScan, 'protocol' | 'network' | 'chain'>>> = Object.freeze({
  'kamino-lend': { protocol: 'Kamino Lend', network: 'Solana', chain: KAMINO_LEND_MAINNET.chain },
  'jupiter-lend': { protocol: 'Jupiter Lend', network: 'Solana', chain: JUPITER_LEND_MAINNET.chain },
});
/** Codes that only limit coverage: the positions that were read are shown beside them (PARTIAL), never reported as a failed read. */
const COVERAGE_CODES: ReadonlySet<string> = new Set(['KAMINO_LEND_DISCOVERY_VANILLA_IDS_ONLY']);
/** The reader's notice of a vault position that was liquidated, and the reserves' own mark of a price past the age its reserve allows (`kamino-lend.ts`). */
const LIQUIDATED = 'JUPITER_LEND_POSITION_LIQUIDATED', OLD_PRICE = 'PRICE_AS_OF_LAST_REFRESH', PRICES_STALE = 'KAMINO_PRICES_STALE';
const UNITS = /^[0-9]{1,40}$/, USD = /^([0-9]{1,30})\.([0-9]{6})$/;
const units = (value: unknown): string | null => typeof value === 'string' && UNITS.test(value) ? BigInt(value).toString() : null;
const bps = (value: unknown): number | null => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
/** A rate as read on chain, sign kept: a Jupiter Lend vault's negative rate magnifier is a real negative APR, never "unavailable". */
const rateBps = (value: unknown): number | null => typeof value === 'number' && Number.isSafeInteger(value) ? value : null;
const usd = (value: unknown): string | null => typeof value === 'string' && USD.test(value) ? value : null;
const microUsd = (value: string) => { const m = USD.exec(value)!; return BigInt(m[1]!) * 1_000_000n + BigInt(m[2]!); };
const fromMicro = (value: bigint) => `${value / 1_000_000n}.${(value % 1_000_000n).toString().padStart(6, '0')}`;
const shortMint = (mint: string) => `${mint.slice(0, 4)}…${mint.slice(-4)}`;
const minUnits = (a: string | null, b: string | null) => a === null || b === null ? null : BigInt(a) < BigInt(b) ? a : b;
function repayAll(protocol: SolanaLendingProtocol, debt: string | null): string | null {
  if (debt === null || BigInt(debt) <= 0n) return null;
  try { return solanaLendingFullRepayCeiling(protocol, BigInt(debt)).toString(); } catch { return null; }
}

export type SolanaLendingPositionRates = { readonly byMarket: ReadonlyMap<string, SolanaLendingMarketView>; readonly observedAt: string | null; readonly slot: number | null; readonly unavailable: string | null };
function ratesOf(protocol: SolanaLendingProtocol, read: SolanaLendingMarketsRead | null): SolanaLendingPositionRates {
  const markets = (read?.markets ?? []).filter(m => m.protocol === protocol && m.status === 'ACTIVE');
  const newest = markets.reduce<SolanaLendingMarketView | null>((latest, m) => !latest || m.slot > latest.slot ? m : latest, null);
  const unavailable = !read ? 'SOLANA_LENDING_READ_FAILED' : read.unavailable.find(u => u.protocol === protocol)?.reason ?? (markets.length ? null : 'SOLANA_LENDING_RATES_UNAVAILABLE');
  return { byMarket: new Map(markets.map(m => [m.marketId, m])), observedAt: newest?.observedAt ?? null, slot: newest?.slot ?? null, unavailable };
}
const amount = (input: Omit<LendingPositionAmount, 'rewardsAprBps' | 'withdrawableUnits' | 'repayAllUnits'> & Partial<LendingPositionAmount>): LendingPositionAmount =>
  ({ rewardsAprBps: null, withdrawableUnits: null, repayAllUnits: null, ...input });

function kaminoView(found: SolanaLendingDiscoveredPosition, view: KaminoObligationView, owner: string, rates: SolanaLendingPositionRates, now: Date): LendingPositionView {
  const marketOf = (reserve: string) => KAMINO_LEND_MAINNET.markets.find(m => m.address === reserve) ?? null;
  const noDebt = view.borrows.length === 0;
  /**
   * Whether a reserve no longer lets its own price be used. Each obligation is read with its reserves, the ones FloFi does not register too, and says it itself: it does not rest on
   * the markets read, which has the registered ones only and can fail alone. Without that, only a market that was read can vouch for its price; an age nobody knows is not a current one.
   */
  const old = ({ reserve, priceValidUntil }: KaminoObligationView['borrows'][number]) => {
    if (priceValidUntil !== undefined) return Math.floor(now.getTime() / 1_000) > priceValidUntil;
    const market = marketOf(reserve), notes = market ? rates.byMarket.get(market.id)?.notes : undefined;
    return !Array.isArray(notes) || notes.includes(OLD_PRICE);
  };
  const oldDeposits = view.deposits.some(old), oldDebts = view.borrows.some(old);
  const supplied = view.deposits.map(d => {
    const market = marketOf(d.reserve), rate = market ? rates.byMarket.get(market.id) : undefined, held = units(d.amount);
    return amount({ marketId: market?.id ?? null, symbol: d.symbol ?? shortMint(d.mint), mint: d.mint, decimals: d.decimals, units: held, valueUsd: old(d) ? null : usd(d.valueUsd),
      aprBps: rate ? rateBps(rate.supplyAprBps) : null, withdrawableUnits: noDebt && rate ? minUnits(held, units(rate.availableLiquidity)) : null });
  });
  const borrowed = view.borrows.map(b => {
    const market = marketOf(b.reserve), rate = market ? rates.byMarket.get(market.id) : undefined, owed = units(b.amount);
    return amount({ marketId: market?.id ?? null, symbol: b.symbol ?? shortMint(b.mint), mint: b.mint, decimals: b.decimals, units: owed, valueUsd: old(b) ? null : usd(b.valueUsd),
      aprBps: rate ? rateBps(rate.borrowAprBps) : null, repayAllUnits: market ? repayAll('kamino-lend', owed) : null });
  });
  const limit = oldDeposits ? null : usd(view.borrowLimitUsd), adjusted = oldDebts ? null : usd(view.adjustedDebtValueUsd);
  const capacity = limit !== null && adjusted !== null ? fromMicro(microUsd(limit) > microUsd(adjusted) ? microUsd(limit) - microUsd(adjusted) : 0n) : null;
  const readOnly: LendingPositionReadOnly | null = found.manageable ? null : /* The kind first: a Multiply account is usually in an elevation group too, and it is never the one a deposit enters. */ view.tag !== 0 ? 'OBLIGATION_TYPE' : view.elevationGroup !== 0 ? 'ELEVATION_GROUP'
    : view.lendingMarket !== KAMINO_MAIN_MARKET.address ? 'MARKET_NOT_SUPPORTED' : [...view.deposits, ...view.borrows].some(e => !marketOf(e.reserve)) ? 'RESERVE_NOT_SUPPORTED' : 'NOT_MANAGEABLE';
  const identifiers: LendingPositionIdentifier[] = [{ kind: 'OBLIGATION', value: view.obligation }, { kind: 'LENDING_MARKET', value: view.lendingMarket },
    ...view.elevationGroup !== 0 ? [{ kind: 'ELEVATION_GROUP' as const, value: String(view.elevationGroup) }] : []];
  const value = (text: string | null): LendingPositionValue | null => text === null ? null : { kind: 'USD', amount: text };
  return { ref: { protocol: 'kamino-lend', chain: KAMINO_LEND_MAINNET.chain, kind: 'KAMINO_OBLIGATION', positionId: view.obligation, owner }, marketId: null,
    label: view.lendingMarket === KAMINO_MAIN_MARKET.address ? 'Kamino Main Market' : 'Kamino Lend market', identifiers, supplied, borrowed,
    collateralValue: value(oldDeposits ? null : usd(view.depositedValueUsd)), debtValue: value(oldDebts ? null : usd(view.debtValueUsd)), borrowCapacity: value(capacity),
    // Without a debt there is no risk for an old price to be wrong about.
    risk: !noDebt && (oldDeposits || oldDebts) ? { model: 'KAMINO_LTV', ltvBps: null, maxLtvBps: null, liquidationLtvBps: null, unread: PRICES_STALE }
      : { model: 'KAMINO_LTV', ltvBps: bps(view.ltvBps), maxLtvBps: bps(view.maxLtvBps), liquidationLtvBps: bps(view.liquidationLtvBps) },
    manageable: found.manageable && readOnly === null, readOnly, slot: view.slot, ratesObservedAt: rates.observedAt, ratesSlot: rates.slot };
}
/** Debt-asset units worth `collateral` at the vault oracle price (1e15 debt per collateral, both normalized to 9 decimals); null when unread. */
function vaultValue(collateral: bigint, price: bigint, collateralDecimals: number, debtDecimals: number): bigint | null {
  if (collateralDecimals > 9 || debtDecimals > 9 || price <= 0n) return null;
  return collateral * 10n ** BigInt(9 - collateralDecimals) * price / 10n ** 15n / 10n ** BigInt(9 - debtDecimals);
}
function vaultView(found: SolanaLendingDiscoveredPosition, view: JupiterVaultPositionView, owner: string, rates: SolanaLendingPositionRates): LendingPositionView {
  const market = JUPITER_LEND_MAINNET.markets.find((m): m is JupiterVaultMarket => m.product === 'JUPITER_VAULT' && m.vaultId === view.vaultId) ?? null;
  const rate = market ? rates.byMarket.get(market.id) : undefined, collateral = units(view.collateral.amount), debt = units(view.debt.amount);
  const price = units(view.oraclePrice), cf = bps(view.collateralFactorBps);
  const worth = collateral !== null && price !== null ? vaultValue(BigInt(collateral), BigInt(price), view.collateral.decimals, view.debt.decimals) : null;
  const token = (raw: bigint | string | null): LendingPositionValue | null => raw === null ? null
    : { kind: 'TOKEN', units: raw.toString(), symbol: view.debt.symbol ?? shortMint(view.debt.mint), decimals: view.debt.decimals };
  const max = worth !== null && cf !== null ? worth * BigInt(cf) / 10_000n : null;
  const capacity = max !== null && debt !== null ? (max > BigInt(debt) ? max - BigInt(debt) : 0n) : null;
  const positionId = view.position ?? view.positionMint;
  const readOnly: LendingPositionReadOnly | null = !market ? 'MARKET_NOT_SUPPORTED' : !view.position ? 'POSITION_UNIDENTIFIED' : found.manageable ? null : 'NOT_MANAGEABLE';
  const identifiers: LendingPositionIdentifier[] = [{ kind: 'VAULT', value: String(view.vaultId) }, ...view.position ? [{ kind: 'POSITION' as const, value: view.position }] : [],
    ...view.nftId !== null ? [{ kind: 'POSITION_NFT' as const, value: String(view.nftId) }] : [], ...view.positionMint ? [{ kind: 'POSITION_MINT' as const, value: view.positionMint }] : []];
  return { ref: { protocol: 'jupiter-lend', chain: JUPITER_LEND_MAINNET.chain, kind: 'JUPITER_VAULT', positionId: positionId ?? `vault-${view.vaultId}`, owner },
    marketId: market?.id ?? null, label: market?.label ?? `Jupiter Lend Borrow · vault ${view.vaultId}`, identifiers,
    supplied: [amount({ marketId: market?.id ?? null, symbol: view.collateral.symbol ?? shortMint(view.collateral.mint), mint: view.collateral.mint, decimals: view.collateral.decimals,
      units: collateral, valueUsd: null, aprBps: rate ? rateBps(rate.supplyAprBps) : null })],
    borrowed: [amount({ marketId: market?.id ?? null, symbol: view.debt.symbol ?? shortMint(view.debt.mint), mint: view.debt.mint, decimals: view.debt.decimals, units: debt,
      valueUsd: null, aprBps: rate ? rateBps(rate.borrowAprBps) : null, repayAllUnits: market ? repayAll('jupiter-lend', debt) : null })],
    collateralValue: token(worth), debtValue: token(debt), borrowCapacity: token(capacity),
    risk: { model: 'JUPITER_VAULT_RATIO', debtRatioBps: bps(view.debtRatioBps), collateralFactorBps: cf, liquidationThresholdBps: bps(view.liquidationThresholdBps),
      liquidationMaxLimitBps: bps(view.liquidationMaxLimitBps) },
    manageable: found.manageable && readOnly === null && positionId !== null, readOnly, slot: view.slot, ratesObservedAt: rates.observedAt, ratesSlot: rates.slot };
}
function earnView(found: SolanaLendingDiscoveredPosition, view: JupiterEarnPositionView, owner: string, rates: SolanaLendingPositionRates): LendingPositionView {
  const market = JUPITER_LEND_MAINNET.markets.find((m): m is JupiterEarnMarket => m.product === 'JUPITER_EARN' && m.fTokenMint === view.fTokenMint) ?? null;
  const rate = market ? rates.byMarket.get(market.id) : undefined, held = units(view.underlying.amount);
  const identifiers: LendingPositionIdentifier[] = [{ kind: 'SHARE_MINT', value: view.fTokenMint }, ...view.shareAccount ? [{ kind: 'SHARE_ACCOUNT' as const, value: view.shareAccount }] : [],
    ...units(view.shares) !== null ? [{ kind: 'SHARES' as const, value: units(view.shares)! }] : []];
  const readOnly: LendingPositionReadOnly | null = !market ? 'MARKET_NOT_SUPPORTED' : found.manageable ? null : 'NOT_MANAGEABLE';
  return { ref: { protocol: 'jupiter-lend', chain: JUPITER_LEND_MAINNET.chain, kind: 'JUPITER_EARN', positionId: view.fTokenMint, owner }, marketId: market?.id ?? null,
    label: market?.label ?? 'Jupiter Lend Earn', identifiers,
    supplied: [amount({ marketId: market?.id ?? null, symbol: view.underlying.symbol ?? shortMint(view.underlying.mint), mint: view.underlying.mint, decimals: view.underlying.decimals,
      units: held, valueUsd: null, aprBps: rate ? rateBps(rate.supplyAprBps) : null,
      rewardsAprBps: rate && rate.incentives === 'INCLUDED_SEPARATELY' ? bps(rate.rewardsAprBps) : null,
      withdrawableUnits: rate ? minUnits(held, units(rate.availableLiquidity)) : null })],
    borrowed: [], collateralValue: null, debtValue: null, borrowCapacity: null, risk: { model: 'NONE' },
    manageable: found.manageable && readOnly === null, readOnly, slot: view.slot, ratesObservedAt: rates.observedAt, ratesSlot: rates.slot };
}
/** One discovered position as the Dashboard's view (null when its shape is not one FloFi knows: it is then reported, never guessed). */
export function solanaLendingPositionView(found: SolanaLendingDiscoveredPosition, owner: string, rates: SolanaLendingPositionRates, now: Date = new Date()): LendingPositionView | null {
  try {
    const view = found.view;
    if (found.protocol === 'kamino-lend' && view.model === 'KAMINO_OBLIGATION') return kaminoView(found, view, owner, rates, now);
    if (found.protocol === 'jupiter-lend' && view.model === 'JUPITER_VAULT') return vaultView(found, view, owner, rates);
    if (found.protocol === 'jupiter-lend' && view.model === 'JUPITER_EARN') return earnView(found, view, owner, rates);
  } catch { /* malformed: reported below */ }
  return null;
}
/**
 * The protocol's own USD price of one whole token, from the value it gives this exact amount (Kamino; 18 decimals, rounded down), so the portfolio
 * snapshot can value an asset no feed and no market source prices. Jupiter Lend states no USD value: nothing is derived for it.
 */
function oraclePrice(entry: LendingPositionAmount): { readonly oraclePriceUsd?: string } {
  if (entry.valueUsd === null || !USD.test(entry.valueUsd) || entry.units === null || BigInt(entry.units) <= 0n) return {};
  const scaled = microUsd(entry.valueUsd) * 10n ** BigInt(entry.decimals + 12) / BigInt(entry.units);
  if (scaled <= 0n) return {};
  const fraction = (scaled % 10n ** 18n).toString().padStart(18, '0').replace(/0+$/, '');
  return { oraclePriceUsd: `${scaled / 10n ** 18n}${fraction ? `.${fraction}` : ''}` };
}
const asset = (entry: LendingPositionAmount): Omit<PositionAsset, 'valuation'> =>
  ({ address: entry.mint, symbol: entry.symbol, decimals: entry.decimals, units: entry.units, ...oraclePrice(entry) });
/**
 * A position's rows: what it supplies (collateral, except an Earn deposit) and what it owes, each carrying the same view. Unvalued here: the
 * Dashboard attaches a fresh live Chainlink valuation to PUBLIC_MAINNET scans only (SOL, USDC, USDT), apart from the protocol's oracle values.
 */
function rowsOf(view: LendingPositionView, rewards: PositionRewards | undefined): DefiPosition[] {
  const value = (entry: Omit<PositionAsset, 'valuation'>): PositionAsset => ({ ...entry, valuation: null });
  const key = lendingPositionKey(view.ref), rows: DefiPosition[] = [];
  if (view.supplied.length || !view.borrowed.length)
    rows.push({ id: `${key}:SUPPLIED`, type: 'SUPPLIED', assets: view.supplied.map(entry => value(asset(entry))), collateralEnabled: view.ref.kind !== 'JUPITER_EARN', lending: view });
  if (view.borrowed.length) rows.push({ id: `${key}:VARIABLE_DEBT`, type: 'VARIABLE_DEBT', assets: view.borrowed.map(entry => value(asset(entry))), lending: view });
  // Of the position and not of one side of it: said on the first of its rows alone, so that nobody adds it twice.
  return rows.map((row, i) => i || !rewards ? row : { ...row, rewards });
}
/** What FloFi's own registry calls a reward's token, by its mint. */
const SYMBOLS: ReadonlyMap<string, string> = new Map(Object.values(SOLANA_MAINNET_TOKENS).map(token => [token.mint, token.symbol]));
const REWARD_CODE = /^KAMINO_[A-Z_]{3,70}$/;
/**
 * What the protocol owes a position beside its principal and its interest. Kamino's farms are read with the obligation (`kamino-farms.ts`); whatever did not come whole and well formed is unread, never
 * zero, an API from before this build included. Jupiter Lend raises the exchange rate of an Earn deposit with its rewards, so they are in the balance and its program has nothing to claim; of a vault it
 * states none, and nothing is said.
 */
export function solanaLendingRewards(found: SolanaLendingDiscoveredPosition): PositionRewards | undefined {
  const { view } = found;
  if (view.model === 'JUPITER_EARN') return { state: 'IN_DEPOSIT' };
  if (view.model !== 'KAMINO_OBLIGATION') return undefined;
  const read = view.rewards as Partial<Record<'ok' | 'code' | 'rewards' | 'observedAt', unknown>> | undefined, unread = (code: unknown): PositionRewards => ({ state: 'UNREAD', code: typeof code === 'string' && REWARD_CODE.test(code) ? code : 'KAMINO_FARMS_UNAVAILABLE' });
  if (!read || read.ok !== true) return unread(read?.code);
  if (!Array.isArray(read.rewards) || read.rewards.length > 40 || typeof read.observedAt !== 'string' || !Number.isFinite(Date.parse(read.observedAt))) return unread(null);
  const items = (read.rewards as Extract<KaminoObligationRewards, { ok: true }>['rewards']).map(reward => typeof reward?.mint === 'string' && BASE58.test(reward.mint) && Number.isInteger(reward.decimals) && reward.decimals >= 0 && reward.decimals <= 18 && units(reward.units) !== null
    ? { address: reward.mint, symbol: SYMBOLS.get(reward.mint) ?? shortMint(reward.mint), decimals: reward.decimals, units: units(reward.units)!,
      ...reward.atLeast ? { recorded: true as const } : {}, ...reward.waiting ? { waiting: true as const } : {} } : null);
  return items.some(item => item === null) ? unread(null) : { state: 'READ', items: items.flatMap(item => item ?? []), observedAt: read.observedAt };
}

/**
 * The Dashboard scan of one protocol from the shared reads. `discovery` null: the read itself failed. Status: a disabled flow is
 * NETWORK_UNAVAILABLE; a failed read with nothing shown, or a MOCKED read on a hosted deployment, UNAVAILABLE; anything skipped, limited or
 * unreadable beside the shown positions (including their current rates) PARTIAL; else COMPLETE ("No positions found" only then).
 */
export function solanaLendingPositionScan(protocol: SolanaLendingProtocol, owner: string, discovery: SolanaLendingPositionsDiscovery | null,
  markets: SolanaLendingMarketsRead | null, options: { readonly now: Date; readonly hosted: boolean }): PositionScan {
  const setup = SOLANA_LENDING_POSITION_SETUP[protocol];
  const empty = (status: PositionScan['status'], notices: readonly PositionScanNotice[] = []): PositionScan =>
    ({ ...setup, status, observedAt: null, provenance: null, positions: [], ...notices.length ? { notices } : {} });
  if (!discovery) return empty('UNAVAILABLE', [{ code: 'SOLANA_LENDING_READ_FAILED', position: null }]);
  const own = discovery.notices.filter(n => n.protocol === protocol), found = discovery.positions.filter(p => p.protocol === protocol);
  if (own.some(n => n.reason === SOLANA_LENDING_DEPLOYMENT[protocol].disabledCode)) return empty('NETWORK_UNAVAILABLE');
  const read = discovery.provenance[protocol];
  const notices: PositionScanNotice[] = own.map(n => ({ code: n.reason, position: n.position }));
  // A read without a stated provenance is never shown as live; MOCKED test data never reaches a hosted deployment.
  if (!read) return empty('UNAVAILABLE', notices.length ? notices : [{ code: 'SOLANA_LENDING_READ_INVALID', position: null }]);
  if (read === 'MOCKED' && options.hosted) return empty('UNAVAILABLE', [{ code: 'SOLANA_LENDING_MOCKED_ON_HOSTED_DEPLOYMENT', position: null }]);
  const failed = notices.some(n => n.position === null && !COVERAGE_CODES.has(n.code));
  if (failed && !found.length) return { ...empty('UNAVAILABLE', notices), provenance: read === 'MOCKED' ? 'MOCKED' : 'PUBLIC_MAINNET' };
  const rates = ratesOf(protocol, markets), views: { readonly view: LendingPositionView; readonly rewards: PositionRewards | undefined }[] = [];
  for (const p of found) {
    const view = solanaLendingPositionView(p, owner, rates, options.now);
    if (view) views.push({ view, rewards: solanaLendingRewards(p) }); else notices.push({ code: 'SOLANA_LENDING_POSITION_UNREADABLE', position: null });
  }
  if (views.length && rates.unavailable) notices.push({ code: 'SOLANA_LENDING_RATES_UNAVAILABLE', position: null });
  // By the key the position had while it was listed, so whoever watched it finds it.
  const liquidated = own.flatMap(n => n.reason === LIQUIDATED && n.position !== null && BASE58.test(n.position)
    ? [lendingPositionKey({ protocol, chain: setup.chain, kind: 'JUPITER_VAULT', positionId: n.position, owner })] : []);
  const observed = discovery.observedAt?.[protocol];
  return { ...setup, status: notices.length ? 'PARTIAL' : 'COMPLETE', observedAt: observed && Number.isFinite(Date.parse(observed)) ? observed : options.now.toISOString(),
    provenance: read === 'MOCKED' ? 'MOCKED' : 'PUBLIC_MAINNET', positions: views.flatMap(({ view, rewards }) => rowsOf(view, rewards)), ...notices.length ? { notices } : {}, ...liquidated.length ? { liquidated } : {}, ...protocol === 'kamino-lend' ? { kamino: kaminoAccountsRead(discovery) } : {} };
}

/** Read one protocol's positions (and its current rates, in parallel) for the connected Solana wallet, through the shared reads only. */
export async function solanaLendingScan(protocol: SolanaLendingProtocol, owner: string, env: Env, now: Date): Promise<PositionScan> {
  const [discovery, markets] = await Promise.all([solanaLendingPositionsRead(env, owner, [protocol]).catch(() => null),
    solanaLendingMarketsRead(env, [protocol]).catch(() => null)]);
  return solanaLendingPositionScan(protocol, owner, discovery, markets, { now, hosted: isHostedDeployment(env) });
}

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/, BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
/**
 * Called by the lending server action with each flow answer: a run of this protocol that reached a final verdict (RECONCILED, DIVERGENT,
 * NOT_EXECUTED) changed — or proved it did not change — the owner's position. On `observe`, the shared lending reads drop that owner's cached
 * positions and the protocol's cached markets (`forgetSolanaLendingReadsAfter`); on `observe` and `status`, the Dashboard's cached scan of that
 * Solana wallet that STARTED before the verdict was recorded (the journal's last entry) is dropped (`forgetWalletPositions`, as
 * `uniswap-liquidity-action.ts` does), so neither the Dashboard nor Chat keeps offering Repay or Withdraw against the pre-operation position.
 * Reads nothing; the answer is returned unchanged.
 */
export function forgetSolanaLendingPositionsAfter<T extends { readonly ok: boolean }>(protocol: SolanaLendingProtocol, method: string, result: T): T {
  if (!result.ok || (method !== 'observe' && method !== 'status')) return result;
  const record = (result as unknown as { readonly value?: unknown }).value as { readonly protocol?: unknown; readonly verdict?: unknown; readonly review?: { readonly owner?: unknown };
    readonly journal?: { readonly entries?: readonly { readonly recordedAt?: unknown }[] } } | null | undefined;
  if (!record || typeof record !== 'object' || record.protocol !== protocol || !['RECONCILED', 'DIVERGENT', 'NOT_EXECUTED'].includes(record.verdict as string)) return result;
  if (method === 'observe') forgetSolanaLendingReadsAfter(record);
  const owner = record.review?.owner, entries = record.journal?.entries, settledAt = Array.isArray(entries) ? entries.at(-1)?.recordedAt : undefined;
  if (typeof owner === 'string' && BASE58.test(owner) && typeof settledAt === 'string' && ISO.test(settledAt))
    forgetWalletPositions({ namespace: 'solana', address: owner }, Date.parse(settledAt));
  return result;
}
