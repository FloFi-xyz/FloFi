// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD AAVE-V3-CARD-CATALOG-FIX-001: the Aave V3 reserve catalog a lending card's own token picker shows, one per action and market.
 *
 * Identity always comes from the registry (`lendingReservesFor`: chain + reserve address + decimals, the label unique within its market);
 * the live market read (`supplyReserves` → `discoverAaveReserves`, matched by address AND label) only orders the options and explains why one
 * cannot be used now. Nothing here is fabricated: an unread fact is omitted (never shown as zero), an unknown status leaves the reserve
 * selectable for authoring, and Simulate re-reads every fact and refuses fail-closed. Choosing an option authors a draft, never a transaction.
 *
 * The four actions differ:
 * - Supply — every reserve open to Supply; reserves the wallet holds come first (by value). A zero balance is a note, never "unsupported"
 *   (a Swap → Supply sequence funds the step from the earlier swap).
 * - Borrow — reserves whose own borrow state allows a loan come first; disabled borrowing, caps, liquidity, isolation and E-Mode close an
 *   option. Account-level limits (no collateral yet, no capacity, health factor) are notes: a later Supply in the same workflow may change them.
 * - Repay — only reserves with a real outstanding debt can be chosen (Simulate refuses repaying a debt that does not exist).
 * - Withdraw — only reserves with a real supplied position can be chosen; liquidity and health factor are shown with it.
 */
import type { AaveAccountSummary, AaveMarketCatalog, AaveReserveReason, AaveReserveStatus, SolanaLendingMarketView } from '@defi-workflow-engine/reference-compiler';
import { AVALANCHE_C_CHAIN, type AaveLendingProfile } from '@defi-workflow-engine/action-registry';
import { lendingReservesFor, lendingSelectable } from './supply-authoring';
import type { CryptoSelection } from './crypto-action-picker';
import { solanaLendingMarketOption, solanaLendingMarketOptions, solanaLendingProtocolLabel, type SolanaLendingMarketOption, type SolanaLendingProtocolId } from './solana-lending-authoring';

export type LendingKind = 'supply' | 'borrow' | 'repay' | 'withdraw';
export type CardReserveReason = AaveReserveReason | 'LABEL_CONFLICT' | 'NO_DEBT' | 'NO_SUPPLY' | 'ACCOUNT_ISOLATION_MODE' | 'SILOED_BORROWING_CONFLICT';
export type CardReserveNote = 'NOT_COLLATERAL' | 'NO_WALLET_BALANCE' | 'NO_COLLATERAL' | 'NO_BORROW_CAPACITY' | 'HEALTH_FACTOR_BELOW_MINIMUM' | 'ACCOUNT_STATE_UNKNOWN' | 'STATUS_UNKNOWN'
  | 'OPENED_BY_EARLIER_STEP';
export type CardReserveEntry = {
  readonly symbol: string; readonly chain: string; readonly network: string; readonly address: string; readonly decimals: number; readonly reserveId: number;
  /** Whether this reserve's live status was read in full (otherwise nothing about it is claimed). */ readonly live: boolean;
  readonly selectable: boolean; readonly reason: CardReserveReason | null; readonly notes: readonly CardReserveNote[];
  /** The action's first group: Supply — held in the wallet; Borrow — borrowable now; Repay — an open debt; Withdraw — a supplied position. */
  readonly primary: boolean;
  /** Base units, only when read. */ readonly walletBalance?: string; readonly supplied?: string; readonly debt?: string;
  /** Informational variable APY (supply APY for Supply/Withdraw, borrow APY for Borrow/Repay). */ readonly apyPercent?: number;
  /** Indicative upper bound for this action now, in base units, only when every input was read (Simulate decides). */ readonly available?: string;
};
export type LendingCardCatalog = {
  readonly kind: LendingKind; readonly network: string; readonly entries: readonly CardReserveEntry[];
  /** LIVE: the market was read; UNAVAILABLE: the read failed; LOADING; NONE: no mainnet market (test networks list the registry only). */
  readonly state: 'LIVE' | 'LOADING' | 'UNAVAILABLE' | 'NONE';
  readonly provenance: 'PUBLIC_MAINNET' | 'MOCKED' | null;
  /** The connected wallet's balances were read (otherwise the list is never filtered by holdings). */ readonly walletKnown: boolean;
  readonly account: AaveAccountSummary | null; readonly block: number | null;
};
export type LiveReserveRead = { readonly catalog: AaveMarketCatalog | null; readonly failed: boolean; readonly loading: boolean } | null;

/** Aave's own minimum Flofi keeps after a Borrow or Withdraw (BORROW_MINIMUM_HEALTH_FACTOR / WITHDRAW_UNSAFE_HEALTH_FACTOR). */
const MINIMUM_HEALTH_FACTOR = 2n * 10n ** 18n;
const big = (value: string | undefined): bigint => { try { return value === undefined ? 0n : BigInt(value); } catch { return 0n; } };
const min = (a: bigint, b: bigint) => a < b ? a : b;
/** The live status of one registry reserve: matched by address and label (a different snapshot never lends its status); incomplete reads are unknown. */
export function liveReserveStatus(catalog: AaveMarketCatalog | null | undefined, reserve: Pick<AaveLendingProfile, 'chain' | 'asset' | 'symbol'>): AaveReserveStatus | null {
  if (!catalog || catalog.chain !== reserve.chain) return null;
  const status = catalog.reserves.find(item => item.asset === reserve.asset && item.symbol === reserve.symbol);
  return status && status.complete !== false ? status : null;
}
/** Reserve-level reason for `kind` (Repay and Withdraw stay open on a frozen reserve, as in Aave). */
export function reserveReason(status: AaveReserveStatus, kind: LendingKind): AaveReserveReason | null {
  if (kind === 'supply') return status.supply.reason;
  if (kind === 'borrow') return status.borrow.reason;
  if (!status.listed) return 'NOT_LISTED_ON_CHAIN';
  if (!status.verified) return 'RESERVE_IDENTITY_MISMATCH';
  if (!status.active) return 'RESERVE_INACTIVE';
  return status.paused ? 'RESERVE_PAUSED' : null;
}
const valueOf = (amount: bigint, status: AaveReserveStatus) => amount * big(status.price) / 10n ** BigInt(status.decimals);

/** Reserves an earlier step of the same workflow opens before this one runs (Withdraw: its Supply; Repay: its Borrow), by underlying address. */
export type LendingCardOptions = { readonly opened?: ReadonlySet<string> };
function entryOf(kind: LendingKind, network: string, profile: AaveLendingProfile, catalog: AaveMarketCatalog | null, options: LendingCardOptions): { readonly entry: CardReserveEntry; readonly rank: bigint } {
  const identity = { symbol: profile.symbol, chain: profile.chain, network, address: profile.asset, decimals: profile.decimals, reserveId: profile.reserveId };
  if (!lendingSelectable(network, profile)) return { entry: { ...identity, live: false, selectable: false, reason: 'LABEL_CONFLICT', notes: [], primary: false }, rank: 0n };
  const status = liveReserveStatus(catalog, profile), account = catalog?.account ?? null;
  if (!status) return { entry: { ...identity, live: false, selectable: true, reason: null, notes: catalog ? ['STATUS_UNKNOWN'] : [], primary: !catalog?.reserves.some(item => item.wallet) }, rank: 0n };
  const notes: CardReserveNote[] = [];
  let reason: CardReserveReason | null = reserveReason(status, kind);
  // Simulate refuses an E-Mode account wherever it reads the account's lending state: every Borrow, Repay and Withdraw, and a Supply of an
  // owner-beneficiary reserve. A Supply that may name another beneficiary (Base USDC) reads only the reserve, so E-Mode does not close it.
  if (!reason && account && account.eMode !== '0' && (kind !== 'supply' || 'ownerBeneficiary' in profile)) reason = 'ACCOUNT_EMODE_UNSUPPORTED';
  // Repay and Withdraw value the position with the oracle; Simulate refuses a reserve without a price.
  if (!reason && (kind === 'repay' || kind === 'withdraw') && big(status.price) === 0n) reason = 'ORACLE_UNAVAILABLE';
  // An unreadable account state is a note (Simulate checks it on chain), never a reason to close the option.
  if (reason === 'ACCOUNT_STATE_UNKNOWN') { reason = null; notes.push('ACCOUNT_STATE_UNKNOWN'); }
  const wallet = status.wallet, balance = big(wallet?.balance), supplied = big(wallet?.supplied), debt = big(wallet?.debt);
  const unit = 10n ** BigInt(status.decimals);
  let primary: boolean, available: bigint | null, rank = 0n;
  if (kind === 'supply') {
    primary = wallet ? balance > 0n : true; rank = wallet ? valueOf(balance, status) : 0n;
    if (wallet && balance === 0n) notes.push('NO_WALLET_BALANCE');
    // BUILD-FLOFI-AVALANCHE-001: the dollars of that market give no borrowing power, which the deposit should not be made to find out.
    if (profile.chain === AVALANCHE_C_CHAIN.chain && !status.collateralEligible) notes.push('NOT_COLLATERAL');
    const headroom = big(status.supplyCap) ? big(status.supplyCap) * unit - big(status.supplied) : null;
    available = wallet ? headroom === null ? balance : min(balance, headroom > 0n ? headroom : 0n) : null;
  } else if (kind === 'borrow') {
    // The account-level refusals Simulate applies to every Borrow (`estimateBorrow`), read from the same market snapshot: an account whose only
    // collateral is an isolated reserve (isolation mode), and a siloed reserve combined with any other debt.
    const known = catalog!.reserves.filter(item => item.complete !== false && item.wallet), collaterals = known.filter(item => item.wallet!.collateralEnabled === true);
    const otherDebt = known.filter(item => item.asset !== status.asset && big(item.wallet!.debt) > 0n);
    if (!reason && collaterals.length === 1 && collaterals[0]!.isolated) reason = 'ACCOUNT_ISOLATION_MODE';
    if (!reason && ((status.siloed && otherDebt.length) || otherDebt.some(item => item.siloed))) reason = 'SILOED_BORROWING_CONFLICT';
    primary = reason === null;
    const headroom = big(status.borrowCap) ? big(status.borrowCap) * unit - big(status.borrowed) : null;
    available = headroom === null ? big(status.availableLiquidity) : min(big(status.availableLiquidity), headroom > 0n ? headroom : 0n);
    if (account) {
      if (big(account.collateralBase) === 0n) notes.push('NO_COLLATERAL');
      else if (big(account.availableBorrowBase) === 0n) notes.push('NO_BORROW_CAPACITY');
      if (big(account.debtBase) > 0n && big(account.healthFactor) < MINIMUM_HEALTH_FACTOR) notes.push('HEALTH_FACTOR_BELOW_MINIMUM');
    }
  } else if (kind === 'repay') {
    // A debt an earlier Borrow of this workflow opens exists when this step is simulated (the sequence runs in order).
    const opened = wallet && debt === 0n && options.opened?.has(profile.asset);
    primary = wallet ? debt > 0n || Boolean(opened) : true; rank = wallet ? valueOf(debt, status) : 0n;
    if (opened) notes.push('OPENED_BY_EARLIER_STEP');
    else if (wallet && debt === 0n && !reason) reason = 'NO_DEBT';
    available = wallet ? min(debt, balance) : null;
  } else {
    const opened = wallet && supplied === 0n && options.opened?.has(profile.asset);
    primary = wallet ? supplied > 0n || Boolean(opened) : true; rank = wallet ? valueOf(supplied, status) : 0n;
    if (opened) notes.push('OPENED_BY_EARLIER_STEP');
    else if (wallet && supplied === 0n && !reason) reason = 'NO_SUPPLY';
    available = wallet ? min(supplied, big(status.availableLiquidity)) : null;
    // A supply that is not collateral backs no debt: the minimum does not apply to taking it out. One an earlier step opens becomes collateral with it.
    if (account && (opened || wallet?.collateralEnabled !== false) && big(account.debtBase) > 0n && big(account.healthFactor) < MINIMUM_HEALTH_FACTOR) notes.push('HEALTH_FACTOR_BELOW_MINIMUM');
  }
  return { rank, entry: { ...identity, live: true, selectable: reason === null, reason, notes, primary,
    ...wallet ? { walletBalance: wallet.balance, supplied: wallet.supplied, debt: wallet.debt } : {},
    apyPercent: kind === 'borrow' || kind === 'repay' ? status.borrowApyPercent : status.supplyApyPercent,
    ...available !== null ? { available: available.toString() } : {} } };
}

/**
 * The card catalog of `kind` on `network`: every registered reserve of its market (none is ever dropped), ordered by the action's first group
 * (by value, largest first, where the wallet was read), then the other usable reserves, then the ones that cannot be used now — each in
 * registry order. A test network has no live market: its registry reserves are listed as they are.
 */
export function lendingCardCatalog(kind: LendingKind, network: string, live: LiveReserveRead, options: LendingCardOptions = {}): LendingCardCatalog {
  const reserves = lendingReservesFor(network), catalog = live?.catalog && reserves[0] && live.catalog.chain === reserves[0].chain ? live.catalog : null;
  const ranked = reserves.map((profile, order) => ({ ...entryOf(kind, network, profile, catalog, options), order }));
  ranked.sort((a, b) => Number(b.entry.primary) - Number(a.entry.primary) || (a.entry.primary && b.entry.primary && a.rank !== b.rank ? (b.rank > a.rank ? 1 : -1) : 0) ||
    Number(b.entry.selectable) - Number(a.entry.selectable) || a.order - b.order);
  return { kind, network, entries: ranked.map(item => item.entry),
    state: !live ? 'NONE' : live.loading ? 'LOADING' : catalog ? 'LIVE' : 'UNAVAILABLE', provenance: catalog?.provenance ?? null,
    walletKnown: Boolean(catalog?.reserves.some(item => item.wallet)), account: catalog?.account ?? null, block: catalog?.block ?? null };
}

/**
 * The options a picker shows: a search covers the whole market catalog (symbol, Aave address-book key or address); otherwise the action's
 * first group (plus the current selection), or everything when `showAll` is on or holdings are unknown. Filtering never removes a reserve
 * from discovery — the toggle and the search always reach it.
 */
export function visibleCardReserves(catalog: LendingCardCatalog, options: { readonly showAll: boolean; readonly query: string; readonly selected?: string | undefined;
  /** Reserves kept in view while the picker is open (the one selected when it opened), so moving the selection never hides them. */ readonly pinned?: ReadonlySet<string> }): readonly CardReserveEntry[] {
  const query = options.query.trim().toLowerCase();
  if (query) {
    const keys = new Map(lendingReservesFor(catalog.network).map(profile => [profile.asset, 'addressBookKey' in profile ? String(profile.addressBookKey).toLowerCase() : '']));
    return catalog.entries.filter(entry => entry.symbol.toLowerCase().includes(query) || keys.get(entry.address)?.includes(query) ||
      (query.startsWith('0x') && entry.address.startsWith(query)));
  }
  if (options.showAll || !hiddenCardReserves(catalog)) return catalog.entries;
  return catalog.entries.filter(entry => entry.primary || entry.symbol === options.selected || options.pinned?.has(entry.symbol));
}
/** How many reserves the toggle reveals (0: nothing is hidden, so no toggle is shown). */
export function hiddenCardReserves(catalog: LendingCardCatalog): number {
  // Holdings unknown (no wallet, or a read failure): the list is never narrowed by them. Borrow narrows by the market's own borrow state.
  if (catalog.kind !== 'borrow' && !catalog.walletKnown) return 0;
  if (catalog.kind === 'borrow' && catalog.state !== 'LIVE') return 0;
  return catalog.entries.filter(entry => !entry.primary).length;
}

/**
 * The earlier step whose delivered output a lending card's saved step spends (the sequence runtime's exact asset identity), and whether the
 * card's draft would end that funding: any change of network or reserve — a Base WETH Supply moved to Arbitrum One is no longer funded by a
 * Base swap even though its label is still WETH.
 *
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a Solana lending draft that moves the step to another protocol or market is flagged like a reserve
 * change. When that market moves exactly the same asset (mint + decimals, e.g. USDC on Kamino Lend → USDC on Jupiter Lend Earn) the delivered
 * output still funds it: `changed` stays false (the sequence funds by asset identity) and `protocolChanged` names the new market by its registry
 * label (it names the protocol's product: "Jupiter Lend Earn · USDC", "Jupiter Lend Borrow · SOL/USDC"), so a market switch within one protocol
 * says what changed and the card says the change is applied with Enter instead of claiming the funding ends. Another asset (the USDC vault →
 * the USDT vault) is `changed`.
 */
export function lendingCardFunding(sequence: { readonly steps: readonly { readonly nodeId: string; readonly fundedBy: number | null }[] } | null, nodeId: string,
  canvasOrder: readonly string[], saved: CryptoSelection | null, draft?: CryptoSelection): { readonly step: number; readonly symbol: string; readonly network: string; readonly changed: boolean;
    readonly protocolChanged?: string } | null {
  const step = sequence?.steps.find(item => item.nodeId === nodeId), producer = step && step.fundedBy !== null ? sequence!.steps[step.fundedBy] : undefined;
  if (!producer || !saved || canvasOrder.indexOf(producer.nodeId) < 0) return null;
  const changed = Boolean(draft && (draft.network !== saved.network || draft.from !== saved.from || solanaAssetChanged(saved, draft)));
  const moved = Boolean(draft && !changed && (draft.protocol !== saved.protocol || draft.market !== saved.market));
  const target = moved && draft!.market && isLendingKind(draft!.action) ? solanaLendingMarketOption(draft!.market, draft!.action)?.label : undefined;
  return { step: canvasOrder.indexOf(producer.nodeId) + 1, symbol: saved.from, network: saved.network, changed,
    ...moved ? { protocolChanged: target ?? solanaLendingProtocolLabel(draft!.protocol ?? '') ?? draft!.network } : {} };
}
const solanaAssetOf = (selection: CryptoSelection) => selection.market && isLendingKind(selection.action) ? solanaLendingMarketOption(selection.market, selection.action)?.asset ?? null : null;
function solanaAssetChanged(saved: CryptoSelection, draft: CryptoSelection): boolean {
  const before = solanaAssetOf(saved), after = solanaAssetOf(draft);
  return Boolean((before || after) && (!before || !after || before.mint !== after.mint || before.decimals !== after.decimals));
}
const isLendingKind = (action: string): action is LendingKind => action === 'supply' || action === 'borrow' || action === 'repay' || action === 'withdraw';

// ---------------------------------------------------------------------------------------------- BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001
/**
 * The Solana lending catalog a Kamino Lend / Jupiter Lend card shows for its action: every pinned market of the protocol that supports the
 * action, in registry order (never ranked here: `compareSolanaLendingMarkets` is the one explainable comparison), each matched to the live
 * read by protocol + market id + market address + asset mint (a view of another market never lends its facts). Protocol-native facts only: the
 * base APR (on chain) and its derived APY, incentives separately, utilization, liquidity in the asset it is denominated in, the collateral
 * parameters, the slot and time read. An unread fact is null ("unavailable"), never zero; an unknown status leaves a market selectable and
 * Simulate reads it again and refuses fail-closed. Earn is never collateral.
 */
/** `CAP_REACHED`: the protocol cap that bounds this action (Supply: deposit cap; Borrow: borrow cap) was read as exactly 0 remaining. */
export type SolanaCardMarketReason = 'MARKET_UNAVAILABLE' | 'OPERATION_UNSUPPORTED' | 'CAP_REACHED';
export type SolanaCardMarketEntry = {
  readonly protocol: SolanaLendingProtocolId; readonly providerLabel: string; readonly marketId: string; readonly market: string; readonly label: string;
  readonly product: SolanaLendingMarketOption['product']; readonly symbol: string; readonly mint: string; readonly decimals: number;
  /** Borrow vaults: [collateral, debt] symbols. */ readonly pair: readonly [string, string] | null; readonly collateralEligible: boolean;
  /** The live view matched this market exactly (otherwise nothing about it is claimed). */ readonly live: boolean;
  readonly selectable: boolean; readonly reason: SolanaCardMarketReason | null;
  /**
   * Base rate read on chain for this action: supply APR (Supply / Withdraw) or borrow APR (Borrow / Repay), basis points; null when unread. A read
   * rate keeps its sign (a Jupiter Lend vault's supply magnifier can make it negative): it is shown signed, never as unavailable.
   */
  readonly rate: 'SUPPLY' | 'BORROW'; readonly aprBps: number | null;
  /** Derived from the APR (e^APR − 1), labelled as such; never the protocol's own figure. */ readonly apyBps: number | null;
  /** Incentives are never part of the rate: shown separately (Jupiter Lend Earn rewards) or stated as not included (Kamino farms). */
  readonly incentives: SolanaLendingMarketView['incentives'] | null; readonly rewardsAprBps: number | null;
  readonly utilizationBps: number | null;
  /** The liquidity figure relevant to this action, in the asset it is denominated in (`units` null when unread); null where none applies. */
  readonly liquidity: { readonly kind: 'AVAILABLE' | 'DEPOSIT_CAP'; readonly units: string | null; readonly symbol: string; readonly decimals: number } | null;
  /** Borrow only: the remaining borrow cap, shown only when it was read as a number (null: uncapped or unread — never claimed either way). */
  readonly borrowCap: { readonly units: string; readonly symbol: string; readonly decimals: number } | null;
  /** Collateral parameters where they apply (Kamino Supply/Withdraw collateral, every Borrow vault operation); null when unread or not applicable. */
  readonly collateral: { readonly maxLtvBps: number | null; readonly liquidationThresholdBps: number | null } | null;
  readonly slot: number | null; readonly observedAt: string | null; readonly provenance: SolanaLendingMarketView['provenance'] | null;
  /** Borrow cards: the closed market notes that explain why borrowing is not offered here (`SOLANA_CARD_MARKET_NOTES`), in the read's order. */
  readonly notes: readonly SolanaCardMarketNote[];
};
/** The market notes a Borrow card states (from the chain read; Simulate refuses the same conditions). */
export const SOLANA_CARD_MARKET_NOTES = Object.freeze(['BORROW_FEE_UNSUPPORTED', 'UTILIZATION_BORROW_BLOCKED'] as const);
export type SolanaCardMarketNote = (typeof SOLANA_CARD_MARKET_NOTES)[number];
/** What each note tells the owner on the card (catalog keys; never "safe", never a health factor). */
export const SOLANA_CARD_MARKET_NOTE_TEXT: Readonly<Record<SolanaCardMarketNote, string>> = Object.freeze({
  BORROW_FEE_UNSUPPORTED: 'Borrowing is not offered in this market: the reserve charges a borrow fee that FloFi does not include in its Review.',
  UTILIZATION_BORROW_BLOCKED: 'Borrowing is not offered in this market right now: its utilization is at the protocol’s borrowing limit.' });
export type SolanaLendingCardRead = { readonly markets: readonly SolanaLendingMarketView[] | null; readonly failed: boolean; readonly loading: boolean } | null;
export type SolanaLendingCardCatalog = { readonly kind: LendingKind; readonly protocol: SolanaLendingProtocolId; readonly entries: readonly SolanaCardMarketEntry[];
  readonly state: 'LIVE' | 'LOADING' | 'UNAVAILABLE'; readonly provenance: SolanaLendingMarketView['provenance'] | null };

/**
 * e^APR − 1 in basis points, rounded toward zero, sign kept (a Jupiter Lend vault's negative rate magnifier is a real negative rate): the same
 * derivation as the compiler's `solanaLendingApyBps` (a test binds the two).
 */
export function solanaLendingCardApyBps(aprBps: number | null): number | null {
  if (aprBps === null || !Number.isFinite(aprBps)) return null;
  const apy = Math.expm1(aprBps / 10_000) * 10_000;
  return apy >= 0 ? Math.floor(apy + 1e-9) : 0 - Math.floor(-apy + 1e-9);
}
const bps = (value: unknown): number | null => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
/** A rate read on chain, sign kept (an unread or non-numeric value is null). */
const signedBps = (value: unknown): number | null => typeof value === 'number' && Number.isFinite(value) ? value : null;
const units = (value: unknown): string | null => typeof value === 'string' && /^[0-9]+$/.test(value) ? value : null;
/** The live view of exactly this registry market (protocol, id, address, asset and — vaults — debt mint), or null. */
export function solanaLiveMarket(markets: readonly SolanaLendingMarketView[] | null | undefined, option: SolanaLendingMarketOption): SolanaLendingMarketView | null {
  const asset = option.collateral ?? option.asset;
  return markets?.find(view => view.protocol === option.protocol && view.marketId === option.marketId && view.market === option.market &&
    view.asset?.mint === asset.mint && view.asset.decimals === asset.decimals && (option.debt === null || (view.debt?.mint === option.debt.mint && view.debt.decimals === option.debt.decimals))) ?? null;
}
function solanaEntryOf(kind: LendingKind, option: SolanaLendingMarketOption, view: SolanaLendingMarketView | null): SolanaCardMarketEntry {
  const rate = kind === 'borrow' || kind === 'repay' ? 'BORROW' as const : 'SUPPLY' as const, vault = option.product === 'JUPITER_VAULT';
  // A cap read as exactly 0 remaining closes the market for this action (as an Aave reserve at its cap); an unread cap claims nothing.
  const cap = view ? units(kind === 'supply' ? view.depositCapRemaining : kind === 'borrow' ? view.borrowCapRemaining : null) : null;
  const reason: SolanaCardMarketReason | null = !view ? null : view.status !== 'ACTIVE' ? 'MARKET_UNAVAILABLE' : !view.operations.includes(kind) ? 'OPERATION_UNSUPPORTED'
    : cap !== null && BigInt(cap) === 0n ? 'CAP_REACHED' : null;
  const aprBps = view ? signedBps(rate === 'BORROW' ? view.borrowAprBps : view.supplyAprBps) : null;
  const notes = kind === 'borrow' && view && Array.isArray(view.notes)
    ? SOLANA_CARD_MARKET_NOTES.filter(note => view.notes.includes(note)) : [];
  // Liquidity is shown only in the asset it counts: a vault's available liquidity is its debt asset (Borrow), never its SOL collateral.
  const liquidity = kind === 'supply' ? { kind: 'DEPOSIT_CAP' as const, units: view ? units(view.depositCapRemaining) : null }
    : kind === 'borrow' || (kind === 'withdraw' && !vault) ? { kind: 'AVAILABLE' as const, units: view ? units(view.availableLiquidity) : null } : null;
  const collateralShown = option.product !== 'JUPITER_EARN' && (vault || kind === 'supply' || kind === 'withdraw');
  return { protocol: option.protocol, providerLabel: option.providerLabel, marketId: option.marketId, market: option.market, label: option.label, product: option.product,
    symbol: option.asset.symbol, mint: option.asset.mint, decimals: option.asset.decimals,
    pair: option.collateral && option.debt ? [option.collateral.symbol, option.debt.symbol] : null, collateralEligible: option.collateralEligible,
    live: Boolean(view), selectable: reason === null, reason, rate, aprBps, apyBps: solanaLendingCardApyBps(aprBps),
    incentives: view?.incentives ?? null, rewardsAprBps: view && view.incentives === 'INCLUDED_SEPARATELY' ? bps(view.rewardsAprBps) : null,
    utilizationBps: view ? bps(view.utilizationBps) : null,
    liquidity: liquidity && { ...liquidity, symbol: option.asset.symbol, decimals: option.asset.decimals },
    borrowCap: kind === 'borrow' && cap !== null ? { units: cap, symbol: option.asset.symbol, decimals: option.asset.decimals } : null,
    collateral: collateralShown ? { maxLtvBps: view ? bps(view.maxLtvBps) : null, liquidationThresholdBps: view ? bps(view.liquidationThresholdBps) : null } : null,
    slot: view && Number.isSafeInteger(view.slot) ? view.slot : null, observedAt: view && typeof view.observedAt === 'string' ? view.observedAt : null, provenance: view?.provenance ?? null,
    notes };
}
export function solanaLendingCardCatalog(kind: LendingKind, protocol: SolanaLendingProtocolId, live: SolanaLendingCardRead): SolanaLendingCardCatalog {
  const markets = live && !live.loading && !live.failed ? live.markets : null;
  const entries = solanaLendingMarketOptions(protocol, kind).map(option => solanaEntryOf(kind, option, solanaLiveMarket(markets, option)));
  const matched = entries.filter(entry => entry.live);
  return { kind, protocol, entries, state: live?.loading ? 'LOADING' : matched.length ? 'LIVE' : 'UNAVAILABLE',
    provenance: matched.some(entry => entry.provenance === 'MOCKED') ? 'MOCKED' : matched[0]?.provenance ?? null };
}
