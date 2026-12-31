// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the protocol-neutral entry points the application calls. Each one dispatches by the node's single
 * adapter (or by the Review's protocol) to Kamino Lend or Jupiter Lend; neither adapter is ever asked to handle the other's node, market or
 * position. Reads never fabricate data: a protocol whose read fails is reported as unavailable with its closed reason code, beside the protocols
 * that did answer, and a partial position discovery says so.
 *
 * `compareSolanaLendingMarkets` is the deterministic, explainable comparison the Chat, Copilot, MCP and Telegram surfaces share: it ranks only
 * markets read from chain, by one stated rule, and returns closed codes (never prose, never a "safe" or guaranteed judgment).
 */
import { SOLANA_LENDING_PROTOCOLS, isSolanaLendingNode, solanaLendingProtocolOf, type SemanticWorkflow, type SolanaLendingProtocol } from '@defi-workflow-engine/workflow-contracts';
import { solanaLendingProfile } from '@defi-workflow-engine/action-registry';
import type { SolanaRpc } from './solana-swap.js';
import { discoverJupiterLendPositionsReport, jupiterLendFullRepayCeiling, readJupiterLendMarkets, readJupiterLendPositionAfter, simulateJupiterLending } from './jupiter-lend.js';
import { type KaminoDepositAccounts, discoverKaminoPositions, kaminoFullRepayCeiling, kaminoObligationManageable, readKaminoMarkets, readKaminoPositionAfter, simulateKaminoLending } from './kamino-lend.js';
import type { SolanaLendingMarketView, SolanaLendingPorts, SolanaLendingPositionView, SolanaLendingReview } from './solana-lending.js';

const CODE = /^[A-Z][A-Z0-9_]{2,80}$/;
/** The closed reason code of a failure (adapter codes are closed upper-case identifiers); anything else is reported generically. */
export const solanaLendingReasonOf = (cause: unknown, fallback = 'SOLANA_LENDING_READ_FAILED'): string => {
  const message = cause instanceof Error ? cause.message : '';
  return CODE.test(message) ? message : fallback;
};
const profileOf = (protocol: SolanaLendingProtocol) => {
  const profile = solanaLendingProfile(protocol);
  if (!profile) throw new Error('SOLANA_LENDING_NETWORK_UNSUPPORTED');
  return profile;
};

/** Simulate the workflow's single Solana lending node with its own protocol's adapter and return the Review the owner approves. */
export async function simulateSolanaLending(workflow: SemanticWorkflow, ownerInput: string, rpc: SolanaRpc, ports: SolanaLendingPorts = {}, now = Date.now()): Promise<SolanaLendingReview> {
  const nodes = workflow.nodes.filter(isSolanaLendingNode);
  const protocol = nodes.length === 1 ? solanaLendingProtocolOf(nodes[0]!) : null;
  if (protocol === 'kamino-lend') return simulateKaminoLending(workflow, ownerInput, rpc, now);
  if (protocol === 'jupiter-lend') return simulateJupiterLending(workflow, ownerInput, rpc, ports, now);
  throw new Error(nodes.length > 1 ? 'SOLANA_LENDING_ISOLATED_ONLY' : 'SOLANA_LENDING_DECLARATION_INVALID');
}

/**
 * The ceiling a surface proposes for "Repay all" of a debt it read (raw units of the debt asset): twice the adapter's own minimum headroom (Kamino:
 * 0.1%, at least 10 units; Jupiter Lend vault: +1 rounding and interest at the protocol's maximum rate over the validity window), so interest that
 * accrues between this read and Simulate still fits. The owner reviews and authorizes this ceiling; the protocol takes the debt at landing, never
 * more than the ceiling (KLend settles min(ceiling, debt); the Jupiter Lend bound makes a larger payback impossible within the transaction's life).
 */
export function solanaLendingFullRepayCeiling(protocol: SolanaLendingProtocol, debt: bigint): bigint {
  if (debt <= 0n) throw new Error('SOLANA_LENDING_NO_DEBT');
  const minimum = protocol === 'kamino-lend' ? kaminoFullRepayCeiling(debt) : jupiterLendFullRepayCeiling(debt);
  return debt + 2n * (minimum - debt);
}

/** The reviewed position as the chain shows it at or after `minContextSlot` (reconciliation), read by the Review's own protocol. */
export async function readSolanaLendingPositionAfter(rpc: SolanaRpc, review: SolanaLendingReview, minContextSlot: number, now = Date.now()): Promise<SolanaLendingPositionView> {
  if (review.protocol === 'kamino-lend') return readKaminoPositionAfter(rpc, review, minContextSlot);
  if (review.protocol === 'jupiter-lend') return readJupiterLendPositionAfter(rpc, review, minContextSlot, now);
  throw new Error('SOLANA_LENDING_PROTOCOL_MISMATCH');
}

export type SolanaLendingUnavailable = { readonly protocol: SolanaLendingProtocol; readonly reason: string };
export type SolanaLendingMarketsRead = { readonly markets: readonly SolanaLendingMarketView[]; readonly unavailable: readonly SolanaLendingUnavailable[] };
/** Every pinned market of the requested protocols, read from chain. A protocol that cannot be read is listed in `unavailable`, never estimated. */
export async function readSolanaLendingMarkets(rpc: SolanaRpc, protocols: readonly SolanaLendingProtocol[] = SOLANA_LENDING_PROTOCOLS, now = Date.now(),
  options: { readonly provenance?: 'PUBLIC_READ_ONLY' | 'MOCKED' } = {}): Promise<SolanaLendingMarketsRead> {
  const wanted = SOLANA_LENDING_PROTOCOLS.filter(p => protocols.includes(p));
  const settled = await Promise.allSettled(wanted.map(protocol => protocol === 'kamino-lend'
    ? readKaminoMarkets(rpc, profileOf(protocol), now, options) : readJupiterLendMarkets(rpc, profileOf(protocol), now, options)));
  const markets: SolanaLendingMarketView[] = [], unavailable: SolanaLendingUnavailable[] = [];
  settled.forEach((result, i) => {
    if (result.status === 'fulfilled') markets.push(...result.value);
    else unavailable.push({ protocol: wanted[i]!, reason: solanaLendingReasonOf(result.reason) });
  });
  return { markets, unavailable };
}

export type SolanaLendingDiscoveredPosition = { readonly protocol: SolanaLendingProtocol; readonly marketId: string | null; readonly view: SolanaLendingPositionView;
  /** True when FloFi can prepare Add supply / Borrow / Repay / Withdraw on it (a vanilla Main Market obligation, or a pinned vault position). */
  readonly manageable: boolean };
export type SolanaLendingDiscoveryNotice = { readonly protocol: SolanaLendingProtocol; readonly reason: string; readonly position: string | null };
export type SolanaLendingDiscovery = { readonly positions: readonly SolanaLendingDiscoveredPosition[];
  /** Positions found but not shown, partial coverage (e.g. `KAMINO_LEND_DISCOVERY_VANILLA_IDS_ONLY`) and protocols that could not be read. */
  readonly notices: readonly SolanaLendingDiscoveryNotice[]; readonly complete: boolean;
  /** Kamino Lend: the ordinary obligations a deposit or a repayment that names none would meet. Absent: not read, or not asked for. */ readonly kaminoDeposits?: KaminoDepositAccounts };
const marketIdOf = (protocol: SolanaLendingProtocol, view: SolanaLendingPositionView): string | null => {
  const markets = profileOf(protocol).markets;
  if (view.model === 'JUPITER_EARN') return markets.find(m => m.product === 'JUPITER_EARN' && m.fTokenMint === view.fTokenMint)?.id ?? null;
  if (view.model === 'JUPITER_VAULT') return markets.find(m => m.product === 'JUPITER_VAULT' && m.vaultId === view.vaultId)?.id ?? null;
  return null;
};
/**
 * The connected owner's lending positions in every pinned market, whether or not FloFi opened them. A Kamino obligation spans reserves, so it
 * carries no single market id. Coverage limits are notices, never silence: `complete` is false whenever anything was skipped or unreadable.
 */
export async function discoverSolanaLendingPositions(rpc: SolanaRpc, owner: string, protocols: readonly SolanaLendingProtocol[] = SOLANA_LENDING_PROTOCOLS,
  now = Date.now()): Promise<SolanaLendingDiscovery> {
  const positions: SolanaLendingDiscoveredPosition[] = [], notices: SolanaLendingDiscoveryNotice[] = [];
  let kaminoDeposits: KaminoDepositAccounts | undefined;
  const kamino = async () => {
    const skipped: { obligation: string; reason: string }[] = [];
    const views = await discoverKaminoPositions(rpc, profileOf('kamino-lend'), owner, { skipped, deposits: value => { kaminoDeposits = value; } });
    for (const view of views) positions.push({ protocol: 'kamino-lend', marketId: null, view, manageable: kaminoObligationManageable(view) });
    for (const s of skipped) notices.push({ protocol: 'kamino-lend', reason: `KAMINO_LEND_${s.reason}`, position: s.obligation === '*' ? null : s.obligation });
  };
  const jupiter = async () => {
    const report = await discoverJupiterLendPositionsReport(rpc, profileOf('jupiter-lend'), owner, now);
    // Manageable exactly when Simulate would accept it (an Earn balance in the owner's ATA; a pinned, unliquidated vault position whose NFT is in the
    // owner's ATA); every position found but not shown is a notice with its address.
    for (const view of report.positions) positions.push({ protocol: 'jupiter-lend', marketId: marketIdOf('jupiter-lend', view), view, manageable: !report.readOnly.has(view) });
    for (const s of report.skipped) notices.push({ protocol: 'jupiter-lend', reason: s.reason, position: s.position });
    if (report.vaultDiscovery.status !== 'COMPLETE') notices.push({ protocol: 'jupiter-lend', reason: report.vaultDiscovery.reason, position: null });
  };
  const wanted = SOLANA_LENDING_PROTOCOLS.filter(p => protocols.includes(p));
  const settled = await Promise.allSettled(wanted.map(p => p === 'kamino-lend' ? kamino() : jupiter()));
  settled.forEach((result, i) => { if (result.status === 'rejected') notices.push({ protocol: wanted[i]!, reason: solanaLendingReasonOf(result.reason), position: null }); });
  const order = (p: SolanaLendingDiscoveredPosition) => `${SOLANA_LENDING_PROTOCOLS.indexOf(p.protocol)}:${p.marketId ?? ''}:${'obligation' in p.view ? p.view.obligation
    : 'position' in p.view ? p.view.position ?? '' : p.view.fTokenMint}`;
  positions.sort((a, b) => order(a) < order(b) ? -1 : order(a) > order(b) ? 1 : 0);
  return { positions, notices, complete: notices.length === 0, ...kaminoDeposits ? { kaminoDeposits } : {} };
}

// ---------------------------------------------------------------------------------------------------------------- deterministic comparison
/** Seconds after which a market read no longer ranks (it is still listed, marked stale). */
export const SOLANA_LENDING_COMPARISON_MAX_AGE_SECONDS = 120;
export const SOLANA_LENDING_COMPARISON_RULES = Object.freeze({
  supply: 'HIGHEST_BASE_SUPPLY_APR_THEN_LIQUIDITY',
  borrow: 'LOWEST_BASE_BORROW_APR_THEN_LIQUIDITY',
});
export type SolanaLendingComparisonQuery = { readonly operation: 'supply' | 'borrow'; readonly mint: string;
  /** Borrow only: restrict vault markets to this collateral mint (Kamino reserves lend against the whole obligation). */
  readonly collateralMint?: string;
  /** Raw units the owner intends to supply or borrow; markets that cannot take it now are listed as ineligible with the reason. */
  readonly amount?: bigint; readonly now: number; readonly maxAgeSeconds?: number };
export type SolanaLendingComparisonCandidate = {
  readonly protocol: SolanaLendingProtocol; readonly providerLabel: string; readonly product: SolanaLendingMarketView['product']; readonly marketId: string; readonly label: string;
  readonly rank: number | null; readonly eligible: boolean; readonly reasons: readonly string[];
  /** Base protocol rate (no incentives), as read on chain, and its continuously compounded APY (derived, disclosed as such). */
  readonly aprBps: number | null; readonly apyBps: number | null;
  /** Incentive stream verified on chain, reported separately and never added to the base rate; `incentives` says whether it was read. */
  readonly rewardsAprBps: number | null; readonly incentives: SolanaLendingMarketView['incentives'];
  readonly utilizationBps: number | null; readonly availableLiquidity: string | null; readonly capRemaining: string | null;
  readonly collateralEligible: boolean; readonly collateral: SolanaLendingMarketView['asset'] | null;
  readonly maxLtvBps: number | null; readonly liquidationThresholdBps: number | null; readonly liquidationPenaltyBps: number | null; readonly borrowFactorPct: number | null;
  readonly slot: number; readonly observedAt: string; readonly ageSeconds: number; readonly provenance: SolanaLendingMarketView['provenance']; readonly notes: readonly string[] };
export type SolanaLendingComparison = { readonly query: { readonly operation: 'supply' | 'borrow'; readonly mint: string; readonly collateralMint: string | null; readonly amount: string | null };
  readonly rule: string; readonly candidates: readonly SolanaLendingComparisonCandidate[]; readonly leader: string | null;
  /** Closed codes: `NO_ELIGIBLE_MARKET`, `PROTOCOL_UNAVAILABLE:<protocol>:<reason>`, `INCENTIVES_EXCLUDED_FROM_RANKING`, `RATES_ARE_VARIABLE`, `EARN_NOT_COLLATERAL`. */
  readonly notes: readonly string[] };

/**
 * APY from an APR in bps by continuous compounding (both protocols accrue per second): e^APR − 1, rounded toward zero to a bps. A negative APR is
 * real (a Jupiter Lend vault's negative rate magnifier makes its borrow exchange price fall: the debt shrinks), so it keeps its sign here and ranks by
 * the same signed value; it is never nulled or floored at zero.
 */
export const solanaLendingApyBps = (aprBps: number | null): number | null => {
  if (aprBps === null || !Number.isFinite(aprBps)) return null;
  const apy = Math.expm1(aprBps / 10_000) * 10_000;
  return apy >= 0 ? Math.floor(apy + 1e-9) : 0 - Math.floor(-apy + 1e-9);
};
const bigOrNull = (value: string | null) => value === null || !/^[0-9]+$/.test(value) ? null : BigInt(value);

/**
 * Rank the read markets for one asset and operation by one stated rule. Supply: highest base supply APR; borrow: lowest base borrow APR; ties by
 * larger available liquidity, then market id. Only ACTIVE, fresh, chain-read markets that accept the operation (and the amount, when given)
 * rank; every other matching market is listed with its closed reasons. Incentives are shown beside the base rate and never change the order.
 */
export function compareSolanaLendingMarkets(read: SolanaLendingMarketsRead, query: SolanaLendingComparisonQuery): SolanaLendingComparison {
  const { operation, mint } = query, maxAge = query.maxAgeSeconds ?? SOLANA_LENDING_COMPARISON_MAX_AGE_SECONDS, amount = query.amount ?? null;
  if (!Number.isSafeInteger(query.now) || amount !== null && amount <= 0n) throw new Error('SOLANA_LENDING_COMPARISON_INVALID');
  // Supply: every market whose deposit asset is the mint (a vault's collateral side included, listed as collateral only). Borrow: Kamino reserves of
  // the mint, and vaults whose debt is the mint (optionally with the requested collateral).
  const matches = read.markets.filter(m => operation === 'supply' ? m.asset.mint === mint
    : m.product === 'JUPITER_VAULT' ? m.debt?.mint === mint && (query.collateralMint === undefined || m.asset.mint === query.collateralMint) : m.asset.mint === mint);
  const candidates = matches.map(m => {
    const reasons: string[] = [], ageSeconds = Math.max(0, Math.floor((query.now - Date.parse(m.observedAt)) / 1000));
    const vault = m.product === 'JUPITER_VAULT';
    // A vault's supply side is collateral for a loan, a different product from a yield deposit: it is listed with its rate, never ranked against them.
    const aprBps = operation === 'supply' ? m.supplyAprBps : m.borrowAprBps;
    const liquidity = operation === 'borrow' ? bigOrNull(m.availableLiquidity) : null;
    const capRemaining = operation === 'supply' ? m.depositCapRemaining : m.borrowCapRemaining;
    if (m.status !== 'ACTIVE') reasons.push('MARKET_UNAVAILABLE');
    if (!m.operations.includes(operation)) reasons.push('OPERATION_UNSUPPORTED');
    if (m.provenance !== 'PUBLIC_READ_ONLY') reasons.push('NOT_A_CHAIN_READ');
    if (!Number.isFinite(Date.parse(m.observedAt)) || ageSeconds > maxAge) reasons.push('STALE');
    if (operation === 'supply' && vault) reasons.push('COLLATERAL_ONLY');
    if (aprBps === null && !(operation === 'supply' && vault)) reasons.push('RATE_UNAVAILABLE');
    // A cap with nothing left, or a borrow market with no liquidity, takes no amount at all: ineligible whether or not an amount was asked.
    const cap = capRemaining === null ? null : bigOrNull(capRemaining);
    if (cap !== null && (cap === 0n || amount !== null && amount > cap)) reasons.push('CAP_EXCEEDED');
    if (operation === 'borrow' && (liquidity === 0n || amount !== null && (liquidity === null || amount > liquidity))) reasons.push('LIQUIDITY_INSUFFICIENT');
    return { protocol: m.protocol, providerLabel: m.providerLabel, product: m.product, marketId: m.marketId, label: m.label, rank: null as number | null,
      eligible: reasons.length === 0, reasons, aprBps, apyBps: solanaLendingApyBps(aprBps), rewardsAprBps: m.rewardsAprBps, incentives: m.incentives,
      utilizationBps: m.utilizationBps, availableLiquidity: m.availableLiquidity, capRemaining,
      collateralEligible: operation === 'supply' ? m.collateralEligible : false, collateral: vault ? m.asset : null,
      maxLtvBps: m.maxLtvBps, liquidationThresholdBps: m.liquidationThresholdBps, liquidationPenaltyBps: m.liquidationPenaltyBps, borrowFactorPct: m.borrowFactorPct,
      slot: m.slot, observedAt: m.observedAt, ageSeconds, provenance: m.provenance, notes: m.notes } satisfies SolanaLendingComparisonCandidate;
  });
  const liquidityOf = (c: SolanaLendingComparisonCandidate) => bigOrNull(c.availableLiquidity) ?? -1n;
  // Signed base APR, the one value both the order and the shown APY derive from (a negative borrow APR is the cheapest, and says so).
  const ranked = candidates.filter(c => c.eligible).sort((a, b) => {
    const rate = operation === 'supply' ? b.aprBps! - a.aprBps! : a.aprBps! - b.aprBps!;
    if (rate !== 0) return rate;
    const la = liquidityOf(a), lb = liquidityOf(b);
    if (la !== lb) return lb > la ? 1 : -1;
    return a.marketId < b.marketId ? -1 : a.marketId > b.marketId ? 1 : 0;
  });
  const rankOf = new Map(ranked.map((c, i) => [c.marketId, i + 1]));
  const ordered = [...ranked, ...candidates.filter(c => !c.eligible).sort((a, b) => a.marketId < b.marketId ? -1 : 1)]
    .map(c => ({ ...c, rank: rankOf.get(c.marketId) ?? null }));
  const notes = ['RATES_ARE_VARIABLE', ...read.unavailable.map(u => `PROTOCOL_UNAVAILABLE:${u.protocol}:${u.reason}`)];
  if (!ranked.length) notes.unshift('NO_ELIGIBLE_MARKET');
  if (ordered.some(c => c.incentives !== 'NONE')) notes.push('INCENTIVES_EXCLUDED_FROM_RANKING');
  if (operation === 'supply' && ordered.some(c => c.product === 'JUPITER_EARN')) notes.push('EARN_NOT_COLLATERAL');
  return { query: { operation, mint, collateralMint: query.collateralMint ?? null, amount: amount?.toString() ?? null },
    rule: SOLANA_LENDING_COMPARISON_RULES[operation], candidates: ordered, leader: ranked[0]?.marketId ?? null, notes };
}
