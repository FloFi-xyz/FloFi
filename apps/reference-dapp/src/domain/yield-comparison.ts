// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (B04): a person's holdings beside the yield markets that take the same asset. Pure: it reads nothing, and FloFi renders its result
 * itself, because every figure here is about the person's money and none of them ever reaches an AI model.
 *
 *  - It compares, it does not advise. Alternatives come in one stated order (`YIELD_COMPARISON_RULE`); no field says which one to choose, and a higher rate is never
 *    called better or safer. What makes a rate less comparable is stated as a flag next to it.
 *  - Only the same exact asset is compared, by address or mint. On another network that means the same issuer's asset (`crossNetworkAsset`), and the move needs a bridge.
 *    ETH and WETH are two assets. Liquidity pools are left out: they hold a second asset and carry impermanent loss.
 *  - One basis on both sides: a market's `apy` is its whole rate, so a position proved to be in a market is compared at that market's `apy` too. Jupiter Lend Earn pays
 *    rewards the snapshot's base rate leaves out: without its market in the list and without its whole rate in the row, what the deposit earns is unknown, and so is every difference.
 *  - The yearly figure is gross and an estimate: today's value at the difference between today's rates, held still for a year.
 *  - A switching cost is known only when the caller supplies a verified amount. Otherwise it is UNKNOWN, and with any cost unknown there is no break-even.
 */
import { AAVE_V3_MARKETS, KAMINO_LEND_PROGRAM, SOLANA_LENDING_PROFILES, solanaLendingAssetOf } from '@defi-workflow-engine/action-registry';
import type { PortfolioSnapshot, SnapshotRow } from './portfolio-snapshot.ts';
import { networkIdentity } from './network-registry.ts';
import { centsText, signedCents } from './portfolio-intelligence.ts';
import { PLATFORM_FEE_BPS } from '../platform-fee/policy.ts';
import { issuerAsset } from './price-assets.ts';
import { aaveYieldId, APY_DIGITS, compareDecimals, cutDecimal, decimalAtLeast, decimalUnits, decimalPerMille, solanaLendingYieldId, subtractDecimals, yieldAssetKey, type YieldMarket } from './yield-market.ts';

/** Same network before others, usual rates before unusual ones, then the higher rate. An order for reading, not a ranking of quality. */
export const YIELD_COMPARISON_RULE = 'SAME_NETWORK_THEN_USUAL_THEN_APY' as const;
export const LOW_TVL_USD = '1000000';
/** From this share of the rate on, in thousandths, rewards are pointed out: they are paid in another token and can end. */
export const REWARD_SHARE_PER_MILLE = 250;

export type SwitchCostKind = 'NETWORK_FEES' | 'PLATFORM_FEE' | 'BRIDGE_FEE' | 'SLIPPAGE';
/** USD amounts to the cent ("1.50") the caller verified, from a quote it holds for this very move, by kind. A kind that is absent or malformed is unknown. */
export type VerifiedSwitchCosts = Readonly<Partial<Record<SwitchCostKind, string>>>;
export type SwitchCosts = { readonly items: readonly { readonly kind: SwitchCostKind; readonly usd: string | 'UNKNOWN' }[]; readonly totalUsd: string | 'UNKNOWN' };
export type YieldComparisonFlag = 'VARIABLE_RATE' | 'OUTLIER' | 'LOW_TVL' | 'TVL_UNKNOWN' | 'REWARD_SHARE';
export type YieldAlternative = {
  readonly market: YieldMarket;
  readonly relation: 'SAME_NETWORK' | 'NEEDS_BRIDGE';
  /** The market's APY minus what the holding earns now, in percentage points, signed; null when the current rate is unknown. */ readonly differencePoints: string | null;
  /** Estimated gross difference over a year at today's value and rates, signed USD; null when it cannot be computed. */ readonly yearlyUsd: string | null;
  readonly costs: SwitchCosts;
  /** Whole days of the difference that pay for the move. Set only when `breakEven` is KNOWN. */ readonly breakEvenDays: number | null;
  readonly breakEven: 'KNOWN' | 'COSTS_UNKNOWN' | 'NO_GAIN';
  readonly flags: readonly YieldComparisonFlag[];
};
type Holding = { /** Stable within the snapshot. */ readonly key: string; readonly wallet: number; readonly network: string; readonly symbol: string; readonly address: string | null;
  readonly valueUsd: string; readonly alternatives: readonly YieldAlternative[]; /** How many matched, beyond the ones listed. */ readonly alternativesTotal: number };
export type IdleHolding = Holding & { /** The token can have a yield of its own where it is (staked ETH, a savings token): it is not idle, and a market's rate would come on top of it. */ readonly earnsByItself?: true };
export type EarningHolding = Holding & { readonly protocol: string; readonly positionId: string | null; /** The market the position is proved to be in, when it is one of `markets`. */ readonly marketId: string | null;
  /** What the deposit earns now, on the basis of the markets beside it; null when that is not known. */ readonly apy: string | null;
  /** A reward rate the provider states for that market and `apy` does not hold: the person may earn it too, so a gain may be smaller than shown. */ readonly apyRewardApart: string | null;
  /** The same position owes a debt: moving the deposit can lower its health factor or be refused. */ readonly backsDebt: boolean };
export type YieldPortfolioComparison = {
  readonly rule: typeof YIELD_COMPARISON_RULE;
  readonly observedAt: string;
  readonly idle: readonly IdleHolding[]; readonly earning: readonly EarningHolding[];
  /** Holdings left out and why, so that a partial comparison never reads as a complete one. */
  readonly notCompared: { readonly unpriced: number; readonly belowMinimum: number; readonly withoutMarket: number; readonly liquidity: number };
  readonly snapshotComplete: boolean;
};
export type YieldComparisonOptions = {
  /** Verified costs of moving one holding (its `key`) into one market (its id), when the caller has them. */ readonly costs?: (holding: string, market: string) => VerifiedSwitchCosts | null;
  readonly minimumUsd?: string; readonly alternatives?: number;
};

/** Tokens whose value grows by itself, by the name the registry gives them: staked and restaked ETH and Bitcoin, savings tokens, and Pendle's fixed-yield ones. */
const GROWING: ReadonlySet<string> = new Set(['wstETH', 'cbETH', 'rETH', 'weETH', 'osETH', 'ETHx', 'ezETH', 'rsETH', 'tETH', 'wrsETH', 'sDAI', 'sUSDe', 'syrupUSDT', 'syrupUSDC', 'LBTC', 'eBTC']);
/** The same by their exact addresses, network by network: a token is one of them by where it is, never by a symbol somebody else could write. */
const EARNS_BY_ITSELF: ReadonlySet<string> = new Set(AAVE_V3_MARKETS.flatMap(market => { const network = networkIdentity(market.chain)?.key; return network ? market.reserves.filter(({ symbol }) => GROWING.has(symbol) || symbol.startsWith('PT-')).map(({ asset }) => `${network}:${yieldAssetKey(network, asset)}`) : []; }));

/** The issuer's asset behind an address, for the few identities FloFi holds on several networks; null for any other, which is then compared on its own network only. */
export const crossNetworkAsset = issuerAsset;
/** "Aave V3" and "aave-v3" name one protocol: positions carry the first, markets the second. */
export const protocolKey = (protocol: string): string => protocol.trim().toLowerCase().replace(/[\s_]+/g, '-');
/** The kind and id that end a lending position's key (`lendingPositionKey`: `<chain>:<protocol>:<kind>:<id>`). */
const positionRef = (row: { readonly positionId: string | null }) => (row.positionId ?? '').split(':').slice(-2);
/**
 * The FloFi market a position's deposit is in, by the position's own identity and exact asset. Aave has one market per
 * asset and network, and FloFi reads Kamino obligations of the Main Market alone. A Jupiter Lend deposit is an Earn deposit only when its share mint says so: the same
 * mint in a Borrow vault is collateral at another rate, in no market a yield is offered in. Null when nothing proves one.
 */
export function marketOfPosition(row: { readonly network: string; readonly protocol: string | null; readonly positionId: string | null; readonly asset: Pick<SnapshotRow['asset'], 'address'> }): string | null {
  const protocol = protocolKey(row.protocol ?? ''), asset = yieldAssetKey(row.network, row.asset.address);
  if (protocol === 'aave-v3') return row.asset.address ? aaveYieldId(row.network, row.asset.address) : null;
  const [kind, id] = positionRef(row), markets = row.network === 'solana' ? SOLANA_LENDING_PROFILES.find(profile => profile.protocol === protocol)?.markets ?? [] : [];
  const market = markets.find(item => (kind === 'KAMINO_OBLIGATION' && item.product === 'KAMINO_RESERVE' || kind === 'JUPITER_EARN' && item.product === 'JUPITER_EARN' && item.fTokenMint === id)
    && yieldAssetKey('solana', solanaLendingAssetOf(item, 'supply')?.mint ?? '') === asset);
  return market ? solanaLendingYieldId(market.id) : null;
}
/** `cents` × `points` percent, in signed cents, cut toward zero. */
function percentOfCents(cents: bigint, points: string): bigint | null {
  const cut = cutDecimal(points, APY_DIGITS), match = cut === null ? null : /^(-?)(\d+)(?:\.(\d+))?$/.exec(cut);
  if (!match) return null;
  const scaled = BigInt(match[2]! + (match[3] ?? '').padEnd(APY_DIGITS, '0'));
  const amount = cents * scaled / (100n * 10n ** BigInt(APY_DIGITS));
  return match[1] ? -amount : amount;
}
function costsOf(relation: YieldAlternative['relation'], verified: VerifiedSwitchCosts | null): SwitchCosts & { readonly cents: bigint | null } {
  const kinds: readonly SwitchCostKind[] = relation === 'NEEDS_BRIDGE' ? ['NETWORK_FEES', 'PLATFORM_FEE', 'BRIDGE_FEE', 'SLIPPAGE'] : ['NETWORK_FEES', 'PLATFORM_FEE'];
  const amounts = kinds.map(kind => { const cents = signedCents(verified?.[kind]); return { kind, cents: cents !== null && cents >= 0n ? cents : null }; });
  const cents = amounts.some(item => item.cents === null) ? null : amounts.reduce((sum, item) => sum + item.cents!, 0n);
  return { items: amounts.map(item => ({ kind: item.kind, usd: item.cents === null ? 'UNKNOWN' : centsText(item.cents) })), totalUsd: cents === null ? 'UNKNOWN' : centsText(cents), cents };
}
/** One move into a yield market, as far as its costs can be known without asking anybody. */
export type OfflineMove = {
  /** The market the deposit leaves, or null for a balance in the wallet. */ readonly from: string | null; readonly to: string;
  /** What enters from the owner's own wallet, in USD to the cent. "0.00" when the deposit takes only what the withdrawal before it delivers: FloFi's fee is of the capital that enters, once. */
  readonly principalUsd: string;
  /** Whether this deployment collects FloFi's fee (`platform-fee/activation.ts`). */ readonly feeCollected: boolean;
  /** SOL in USD, or null when it was not read. */ readonly solUsd: string | null;
  /** Every account the move uses was read to exist (`solanaAccountsExist`), so it pays no rent. */ readonly accountsExist: boolean;
};
/** The most lamports one operation of a Solana lending market can pay for its transaction: the base fee and the reviewed priority fee at the protocol's compute limit. */
function lendingFeeLamports(marketId: string): bigint | null {
  const id = /^solana-lending:(.+)$/.exec(marketId)?.[1], profile = id === undefined ? undefined : SOLANA_LENDING_PROFILES.find(item => item.markets.some(market => market.id === id));
  return profile ? BigInt(profile.baseFeeLamports) + (BigInt(profile.maximumComputeUnits) * BigInt(profile.computeUnitPriceMicroLamports) + 999_999n) / 1_000_000n : null;
}
/**
 * The costs of a move that are known offline, each an upper bound in cents, and nothing else: what is absent here is unknown, and one unknown kind means no break-even
 * (`costsOf`). FloFi's own fee follows from the capital that enters. A network fee is known only on Solana, whose registered lending transactions have a fixed limit, and
 * only when no account has to be created: an EVM fee needs an estimate, which Simulate makes. A bridge fee and slippage need a live quote and are never here.
 */
export function offlineSwitchCosts(move: OfflineMove): VerifiedSwitchCosts {
  const principal = signedCents(move.principalUsd), steps = move.from === null ? [move.to] : [move.from, move.to], fees = steps.map(lendingFeeLamports);
  const price = move.accountsExist && fees.every(fee => fee !== null) ? decimalUnits(move.solUsd, 8) : null;
  // Lamports × (USD × 10^8) ÷ 10^15 is cents, rounded up.
  const network = price !== null && price > 0n ? (fees.reduce<bigint>((sum, fee) => sum + fee!, 0n) * price + 999_999_999_999_999n) / 1_000_000_000_000_000n : null;
  const platform = principal === null || principal < 0n ? null : move.feeCollected ? (principal * BigInt(PLATFORM_FEE_BPS) + 9_999n) / 10_000n : 0n;
  return { ...network === null ? {} : { NETWORK_FEES: centsText(network) }, ...platform === null ? {} : { PLATFORM_FEE: centsText(platform) } };
}
/**
 * Whether a move between Solana lending markets creates no account, judged from the wallet's own snapshot: it already has a deposit in the market it enters (its obligation, farm
 * account or share account are there), and, when it leaves another market, a balance of the asset in the wallet for the withdrawal to land in. SOL is wrapped and unwrapped inside
 * the transaction itself. A wallet with two Kamino obligations is not judged: which one a deposit enters is decided when it is prepared.
 */
export function solanaAccountsExist(rows: readonly SnapshotRow[], wallet: number, from: string | null, to: string): boolean {
  const own = rows.filter(row => row.wallet === wallet && row.network === 'solana' && !row.readOnly), supplied = own.filter(row => row.kind === 'SUPPLIED' && row.units !== '0');
  const target = supplied.filter(row => marketOfPosition(row) === to), id = /^solana-lending:(.+)$/.exec(to)?.[1], profile = SOLANA_LENDING_PROFILES.find(item => item.markets.some(market => market.id === id));
  if (!target.length || !profile || profile.protocol === 'kamino-lend' && new Set(own.filter(row => protocolKey(row.protocol ?? '') === 'kamino-lend').map(row => row.positionId)).size !== 1) return false;
  const asset = yieldAssetKey('solana', target[0]!.asset.address);
  return from === null || asset === 'native' || own.some(row => row.kind === 'LIQUID' && row.units !== null && row.units !== '0' && yieldAssetKey('solana', row.asset.address) === asset);
}
/** Lamports an account needs to exist, by its bytes: the rate `network-fees.ts` counts a token account at. The network may ask for less, never for more. */
const accountLamports = (bytes: number): bigint => BigInt(128 + bytes) * 6_960n;
/** BUILD-FLOFI-UFA-008: whether a Kamino Lend deposit that names no account could be refused for it: the wallet has two, or one FloFi only shows (another type, an elevation group). Known before a bridge brings money for it. */
export const kaminoAccountUnclear = (rows: readonly SnapshotRow[], wallet: number): boolean => { const own = rows.filter(row => row.wallet === wallet && row.network === 'solana' && row.positionId !== null && protocolKey(row.protocol ?? '') === 'kamino-lend'); return own.some(row => row.readOnly) || new Set(own.map(row => row.positionId)).size > 1; };
/**
 * BUILD-FLOFI-UFA-008: the most SOL a deposit in this market takes for the accounts it opens, judged from the wallet's own snapshot. Kamino Lend: the wallet's profile and loan account, once, and one farm account for
 * each market. Jupiter Lend Earn: the account of its shares. Zero when the wallet already deposits there. It is not a fee, and FloFi has no step that takes it back, so it counts as a cost.
 */
export function lendingAccountsRent(rows: readonly SnapshotRow[], wallet: number, marketId: string): bigint {
  const id = solanaLendingYieldId(marketId), profile = SOLANA_LENDING_PROFILES.find(item => item.markets.some(market => market.id === marketId));
  if (!profile || solanaAccountsExist(rows, wallet, null, id)) return 0n;
  if (profile.protocol === 'jupiter-lend') return accountLamports(165);
  const { obligation, userMetadata } = KAMINO_LEND_PROGRAM.accounts, farm = accountLamports(KAMINO_LEND_PROGRAM.farmUserStateSize);
  const opened = rows.some(row => row.wallet === wallet && row.network === 'solana' && !row.readOnly && protocolKey(row.protocol ?? '') === 'kamino-lend' && positionRef(row)[0] === 'KAMINO_OBLIGATION');
  return opened ? farm : farm + accountLamports(obligation.size) + accountLamports(userMetadata.size);
}
/** What makes a rate less comparable. The reward share is of the rewards inside `apy`: a reward the provider states beside a rate read on chain is not part of that rate. */
export function yieldFlags(market: YieldMarket): readonly YieldComparisonFlag[] {
  const reward = decimalPerMille(market.source === 'FLOFI_ONCHAIN' || market.apyBase !== null ? subtractDecimals(market.apy, market.apyBase) : market.apyReward, market.apy);
  return ['VARIABLE_RATE', ...market.outlier ? ['OUTLIER' as const] : [], ...market.tvlUsd === null ? ['TVL_UNKNOWN' as const] : decimalAtLeast(market.tvlUsd, LOW_TVL_USD) ? [] : ['LOW_TVL' as const],
    ...reward !== null && reward >= REWARD_SHARE_PER_MILLE ? ['REWARD_SHARE' as const] : []];
}
/** A market a deposit of one asset can be compared with: a stated rate, open as far as FloFi knows, and nothing but that asset in it. */
const comparable = (market: YieldMarket) => market.apy !== null && market.execution.kind !== 'CLOSED_NOW' && market.category !== 'LIQUIDITY' && market.tokens.length === 1;

export function compareWithPortfolio(snapshot: PortfolioSnapshot, markets: readonly YieldMarket[], options: YieldComparisonOptions = {}): YieldPortfolioComparison {
  const offers = markets.filter(comparable), minimum = signedCents(options.minimumUsd ?? '1.00') ?? 100n, shown = Math.min(Math.max(Math.trunc(options.alternatives ?? 5), 1), 20);
  const left = { unpriced: 0, belowMinimum: 0, withoutMarket: 0, liquidity: 0 };

  /** The markets that take this exact asset, except the one it is already in. `apy`: what it earns now. */
  function holdingOf(row: SnapshotRow, key: string, cents: bigint, apy: string | null, current: (market: YieldMarket) => boolean): Holding {
    const asset = yieldAssetKey(row.network, row.asset.address), issuer = crossNetworkAsset(row.network, row.asset.address);
    const alternatives = offers.flatMap((market): YieldAlternative[] => {
      const [token] = market.tokens, same = market.network === row.network;
      if (current(market) || !(same ? yieldAssetKey(market.network, token!.address) === asset : issuer !== null && crossNetworkAsset(market.network, token!.address) === issuer)) return [];
      const relation = same ? 'SAME_NETWORK' as const : 'NEEDS_BRIDGE' as const, differencePoints = subtractDecimals(market.apy, apy);
      const yearly = differencePoints === null ? null : percentOfCents(cents, differencePoints), costs = costsOf(relation, options.costs?.(key, market.id) ?? null);
      const breakEven = yearly !== null && yearly <= 0n ? 'NO_GAIN' as const : yearly === null || costs.cents === null ? 'COSTS_UNKNOWN' as const : 'KNOWN' as const;
      return [{ market, relation, differencePoints, yearlyUsd: yearly === null ? null : centsText(yearly), costs: { items: costs.items, totalUsd: costs.totalUsd },
        breakEvenDays: breakEven === 'KNOWN' ? Number((costs.cents! * 365n + yearly! - 1n) / yearly!) : null, breakEven, flags: yieldFlags(market) }];
    });
    alternatives.sort((a, b) => Number(a.relation === 'NEEDS_BRIDGE') - Number(b.relation === 'NEEDS_BRIDGE') || Number(a.market.outlier) - Number(b.market.outlier)
      || -(compareDecimals(a.market.apy, b.market.apy) ?? 0) || (a.market.id < b.market.id ? -1 : 1));
    return { key, wallet: row.wallet, network: row.network, symbol: row.asset.symbol, address: row.asset.address, valueUsd: centsText(cents), alternatives: alternatives.slice(0, shown),
      alternativesTotal: alternatives.length };
  }
  /** The row's value when it can be compared; otherwise it is counted under why not. */
  function valueOf(row: SnapshotRow): bigint | null {
    const cents = signedCents(row.valueUsd);
    if (cents === null) { left.unpriced += 1; return null; }
    if (cents < minimum) { left.belowMinimum += 1; return null; }
    return cents;
  }

  const idle: IdleHolding[] = [], earning: EarningHolding[] = [];
  // A debt read as exactly zero is none; one that was not read may be there.
  const debts = snapshot.rows.filter(row => row.kind === 'DEBT' && row.protocol !== null && row.units !== '0');
  snapshot.rows.forEach((row, index) => {
    if (row.kind === 'LIQUIDITY') { left.liquidity += 1; return; }
    if (row.kind !== 'LIQUID' && row.kind !== 'SUPPLIED') return;
    const cents = valueOf(row);
    if (cents === null) return;
    if (row.kind === 'LIQUID') {
      // Idle means it earns nothing where it is, so the whole rate is the difference. A token that grows by itself keeps doing so inside a market, so there too the whole rate is what is added.
      const holding = holdingOf(row, `${row.wallet}:${row.asset.key}`, cents, '0', () => false);
      if (holding.alternativesTotal) idle.push(EARNS_BY_ITSELF.has(`${row.network}:${yieldAssetKey(row.network, row.asset.address)}`) ? { ...holding, earnsByItself: true } : holding); else left.withoutMarket += 1;
      return;
    }
    const protocol = protocolKey(row.protocol ?? ''), asset = yieldAssetKey(row.network, row.asset.address);
    const own = marketOfPosition(row);
    const inIt = (market: YieldMarket) => own !== null && (market.id === own
      // The provider also lists other instances of one protocol (Aave Prime, other Kamino markets): only the one FloFi's registry proved is where the position is.
      || market.source === 'DEFILLAMA' && market.execution.kind === 'EXECUTABLE' && market.execution.action === 'supply' && market.protocol === protocol && market.network === row.network
        && market.tokens.length === 1 && yieldAssetKey(market.network, market.tokens[0]!.address) === asset && (market.execution.market === null || solanaLendingYieldId(market.execution.market) === own));
    // A market has one supply rate, so the market's is the position's. The rate the snapshot read is the same one, except where it may leave Jupiter Lend Earn's rewards out.
    const mine = markets.find(inIt) ?? null, live = mine?.source === 'FLOFI_ONCHAIN' ? mine.apy : null, base = protocol === 'jupiter-lend' && positionRef(row)[0] !== 'JUPITER_VAULT';
    const stated = cutDecimal(base ? row.apyRewardedPercent ?? null : row.apyPercent, APY_DIGITS), apy = live ?? stated ?? mine?.apy ?? null, apart = base || !mine ? null : live !== null ? mine.enrichment?.apyReward : stated !== null ? mine.apyReward : null;
    earning.push({ ...holdingOf(row, `${row.wallet}:${row.positionId ?? index}:${row.asset.key}`, cents, apy, inIt), protocol, positionId: row.positionId, marketId: mine?.id ?? null, apy,
      apyRewardApart: apart && compareDecimals(apart, '0') === 1 ? apart : null,
      // An Aave account is one position; each Kamino obligation and Jupiter Lend vault is its own, and an Earn deposit backs none of them.
      backsDebt: debts.some(debt => debt.wallet === row.wallet && debt.network === row.network && protocolKey(debt.protocol!) === protocol && (debt.positionId === null || row.positionId === null || debt.positionId === row.positionId)) });
  });
  const byValue = (a: Holding, b: Holding) => { const difference = signedCents(b.valueUsd)! - signedCents(a.valueUsd)!; return difference > 0n ? 1 : difference < 0n ? -1 : a.key < b.key ? -1 : 1; };
  return { rule: YIELD_COMPARISON_RULE, observedAt: snapshot.observedAt, idle: idle.sort(byValue), earning: earning.sort(byValue), notCompared: left, snapshotComplete: snapshot.totals.complete };
}
