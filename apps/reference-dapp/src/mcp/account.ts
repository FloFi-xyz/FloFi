// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UNIVERSAL-CHANNELS-001: the account-scoped reads an external conversation needs so the person never has to open the FloFi
 * Dashboard to answer "which wallets?", "what do I hold?" or "what did I run?":
 *
 *   get_account     who this connection acts for: the client, its scopes and the wallets the account linked on FloFi (each proven by the
 *                   wallet's own sign-in message on `/connections`), and where to link another one
 *   get_portfolio   balances (the Dashboard's read-only wallet portfolio) and protocol positions of linked wallets only, and the canonical snapshot over all of
 *                   them (BUILD-FLOFI-DEFI-INTELLIGENCE-001): the totals, allocation, debt, risk and gaps the FloFi app shows for the same wallets
 *   list_executions the linked wallets' recent runs across every flow (the Dashboard history read), with the canonical lifecycle
 *
 * The wallets come only from the authenticated principal (`principalOwners`): never an address a request names that the account did not
 * link. Every read is read-only public chain state or the owner's own durable records; nothing here can sign, submit, authorize or link.
 * An account is identified by its linked wallets, never by an e-mail, a username or client metadata.
 */
import { canonicalRunLifecycle } from '../domain/canonical-execution-status.ts';
import type { PositionScan } from '../domain/defi-positions.ts';
import type { LendingPositionAmount, LendingPositionView } from '../domain/solana-lending-positions.ts';
import { availablePart, collectablePart, networkName, riskText, snapshotGroups, snapshotHeadline, snapshotParts, unreadRewards, walletFigures, type SnapshotLeft } from '../domain/portfolio-snapshot-text.ts';
import type { PortfolioSnapshot, SnapshotRow, SnapshotShare } from '../domain/portfolio-snapshot.ts';
import { centsText, signedCents } from '../domain/portfolio-intelligence.ts';
import { HELD_PARTS } from '../domain/spendable-balance.ts';
import { shortAddress, type WalletPortfolio } from '../domain/wallet-portfolio.ts';
import { conversationState, executionState } from '../platform/conversation-state.ts';
import { principalOwners, principalScopes, type McpPrincipal, type McpWalletOwner } from './config.ts';
export { deploymentPortfolioPort } from '../server/portfolio-reads.ts';
export type { PortfolioReadPort } from '../domain/defi-positions.ts';
import { untrustedText } from './market.ts';
import type { McpRuntime } from './runtime.ts';

/** At most this many linked wallets are read per call (each read touches several public networks). */
export const MAX_ACCOUNT_WALLETS = 4;
export const MAX_PORTFOLIO_HOLDINGS = 40;

const label = (wallet: McpWalletOwner) => { try { return shortAddress(wallet.address); } catch { return `${wallet.address.slice(0, 6)}…${wallet.address.slice(-4)}`; } };
/** The linked wallets a call reads: the account's own links only (never an address a request names), at most MAX_ACCOUNT_WALLETS. */
export const linkedOwners = (principal: McpPrincipal): readonly McpWalletOwner[] => principalOwners(principal).slice(0, MAX_ACCOUNT_WALLETS);
/** The linked wallets whose balances and positions may be read (links made after `/connections` disclosed those reads); OAuth accounts only. */
export const portfolioOwners = (principal: McpPrincipal): readonly McpWalletOwner[] => principal.kind === 'mcp-oauth' ? principal.portfolioOwners ?? [] : [];
const sameWallet = (a: McpWalletOwner, b: McpWalletOwner) => a.namespace === b.namespace && a.address === b.address;
/**
 * BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001 (P0): why a linked wallet's balances cannot be read, or null when they can. A deployment that reads no
 * balances (FLOFI_MCP_PORTFOLIO_LINKS_FROM unset, invalid or still in the future) is an operator setting that re-linking cannot change; only a link
 * made before a configured, effective consent instant is renewed by re-linking. A static credential has no FloFi account, so no consent at all.
 */
export type BalancesUnreadableReason = 'DEPLOYMENT_PORTFOLIO_READS_NOT_ENABLED' | 'DEPLOYMENT_PORTFOLIO_READS_NOT_YET_EFFECTIVE' | 'LINK_PREDATES_PORTFOLIO_CONSENT'
  | 'NO_FLOFI_ACCOUNT';
export function portfolioReadState(principal: McpPrincipal): { readonly status: 'ENABLED' | 'NOT_ENABLED' | 'NOT_YET_EFFECTIVE' | 'NOT_AN_ACCOUNT'; readonly since: string | null } {
  if (principal.kind !== 'mcp-oauth') return { status: 'NOT_AN_ACCOUNT', since: null };
  const reads = principal.portfolioReads;
  // A principal built without the gateway's consent state (an older caller) is judged by its consented links alone, as before.
  if (!reads) return { status: (principal.portfolioOwners ?? []).length ? 'ENABLED' : 'NOT_ENABLED', since: null };
  return { status: reads.status, since: reads.status === 'NOT_ENABLED' ? null : reads.since };
}
export function balancesUnreadableReason(principal: McpPrincipal, wallet: McpWalletOwner): BalancesUnreadableReason | null {
  if (portfolioOwners(principal).some(p => sameWallet(p, wallet))) return null;
  const state = portfolioReadState(principal).status;
  return state === 'NOT_AN_ACCOUNT' ? 'NO_FLOFI_ACCOUNT' : state === 'NOT_ENABLED' ? 'DEPLOYMENT_PORTFOLIO_READS_NOT_ENABLED'
    : state === 'NOT_YET_EFFECTIVE' ? 'DEPLOYMENT_PORTFOLIO_READS_NOT_YET_EFFECTIVE' : 'LINK_PREDATES_PORTFOLIO_CONSENT';
}
/** How many linked wallets a call did not read (beyond MAX_ACCOUNT_WALLETS): a call that skipped any is never complete. */
export const omittedOwners = (principal: McpPrincipal): number => Math.max(0, principalOwners(principal).length - MAX_ACCOUNT_WALLETS);

export function accountView(principal: McpPrincipal, origin: string) {
  const owners = principalOwners(principal), linkUrl = `${origin}/connections`, reads = portfolioReadState(principal);
  const wallets = owners.map(o => {
    // Balances and positions are read only for a link made after the Connections page asked for that; re-linking there renews consent.
    const reason = balancesUnreadableReason(principal, o);
    return { namespace: o.namespace, network: o.namespace === 'eip155' ? 'EVM' : 'SOLANA', address: o.address, label: label(o), balancesReadable: reason === null,
      ...reason ? { balancesUnreadableReason: reason } : {} };
  });
  const readable = wallets.some(w => w.balancesReadable), predates = wallets.some(w => w.balancesUnreadableReason === 'LINK_PREDATES_PORTFOLIO_CONSENT');
  const portfolioStep = readable ? ['get_portfolio for balances and positions of the wallets whose balancesReadable is true'] : [];
  const consentStep = predates ? ['A wallet linked before FloFi disclosed balance reads (balancesUnreadableReason LINK_PREDATES_PORTFOLIO_CONSENT) becomes ' +
    'readable once the person links it again on linkWallet.url, where linking a wallet also allows balance and position reads; nothing is read meanwhile.'] : [];
  const deploymentStep = owners.length && (reads.status === 'NOT_ENABLED' || reads.status === 'NOT_YET_EFFECTIVE')
    ? ['This FloFi deployment does not read balances or positions through this connection yet. Linking the wallet again does not change that; tell the ' +
      'person it is a FloFi setting. Runs, evidence and history of these wallets are still readable.'] : [];
  return {
    authenticated: true, kind: principal.kind === 'mcp-oauth' ? 'FLOFI_ACCOUNT_VIA_OAUTH' : 'DEVELOPER_CREDENTIAL',
    ...principal.kind === 'mcp-oauth' ? { client: principal.clientName } : {}, scopes: [...principalScopes(principal)],
    wallets, walletCount: owners.length,
    // BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001 (P0): the deployment's own balance-read state, so wallet states and get_portfolio always agree.
    portfolioReads: { status: reads.status, ...reads.since ? { consentSince: reads.since } : {} },
    identity: 'The account is identified by the wallets linked to it on FloFi, each proven by that wallet\'s own sign-in message — never by an e-mail, ' +
      'username or app metadata. Runs, evidence and execution history follow these wallets across the FloFi web app, ChatGPT and Claude. Approval requests ' +
      'belong to this FloFi account: every connection of the account (list_approvals) sees and can withdraw them. Any wallet that proves itself on FloFi\'s ' +
      'approval page can claim one (it need not be a linked wallet); claiming authorizes nothing until that wallet signs.',
    ...principal.kind === 'mcp-oauth' ? { linkWallet: { url: linkUrl, how: 'Open this FloFi page, sign in with the same FloFi connection, connect the wallet and confirm ' +
      'its sign-in message. That message moves no funds and grants no spending authority. The same page removes a link or withdraws an open approval request.' } } : {},
    nextSteps: owners.length ? [...portfolioStep, ...consentStep, ...deploymentStep, 'list_executions for their recent runs']
      : principal.kind === 'mcp-oauth' ? ['No wallet is linked yet: share linkWallet.url with the person. Composing, reviewing, simulating and requesting approval work without a linked wallet.']
        : ['This developer credential has no granted wallets.'],
  };
}

/**
 * What a token says it is called: written by whoever deployed it, so it is data and never an instruction, and it can never trip the output guard (one airdropped token would
 * otherwise make every answer of that account fail). A token that states nothing readable is named by its own address.
 */
const tokenSymbol = (symbol: string, address: string | null) => untrustedText(symbol, 32) ?? (address ? shortAddress(address) : 'UNKNOWN');
const tokenName = (name: string | null) => untrustedText(name, 80);
/** A portfolio snapshot reduced to what a conversation shows: per-network read status and the listed holdings (largest priced first). */
export function portfolioView(wallet: McpWalletOwner, portfolio: WalletPortfolio) {
  const holdings = [...portfolio.holdings].sort((a, b) => Number(b.valueUsd ?? -1) - Number(a.valueUsd ?? -1)).slice(0, MAX_PORTFOLIO_HOLDINGS);
  // A network that could not be read, or whose listed tokens were only partly checked, leaves the snapshot incomplete (never zero, never a total).
  const unread = portfolio.networks.filter(n => n.status === 'UNAVAILABLE' || (n.status === 'READ' && n.tokens !== 'ALL')).map(n => n.id);
  const holdingsOmitted = Math.max(0, portfolio.holdings.length - holdings.length);
  return { wallet: { namespace: wallet.namespace, address: wallet.address, label: label(wallet) }, observedAt: portfolio.observedAt,
    complete: unread.length === 0 && holdingsOmitted === 0, ...unread.length ? { incompleteNetworks: unread } : {},
    pricedTotalUsd: portfolio.pricedTotalUsd, pricedTotalCovers: 'Priced holdings of the networks that were read only; unpriced and unread assets are not included.',
    unpricedCount: portfolio.unpricedCount, unlistedTokens: portfolio.unlisted, priceSource: portfolio.priceSource,
    networks: portfolio.networks.map(n => ({ id: n.id, name: n.name, status: n.status, provenance: n.provenance, observedAt: n.observedAt, tokens: n.tokens,
      uncheckedTokens: n.uncheckedTokens, code: n.code })),
    // `displayUnits` (at `decimals`) is what to show: a Stock Token's underlying shares or a Token-2022 balance by its own on-chain rules. `rawUnits`
    // is the on-chain base amount, withheld when the balance cannot be interpreted safely (`unavailableCode`).
    holdings: holdings.map(h => ({ network: h.networkId, symbol: tokenSymbol(h.symbol, h.address), name: tokenName(h.name) ?? tokenSymbol(h.symbol, h.address), tokenAddress: h.address, decimals: h.decimals,
      displayUnits: h.displayUnits, displayBasis: h.displayBasis, rawUnits: h.displayUnits === null ? null : h.units, unavailableCode: h.unavailableCode,
      valueUsd: h.valueUsd, priceObservedAt: h.price?.observedAt ?? null, priceSource: h.price?.source ?? null, provenance: h.provenance, native: h.native })),
    holdingsOmitted };
}
/** An 18-decimal fixed-point value (Aave's health factor) as a decimal string with 4 places, truncated; the raw value is kept beside it. */
function wad(value: string): string | null {
  if (!/^\d{1,78}$/.test(value)) return null;
  const raw = BigInt(value), whole = raw / 10n ** 18n, fraction = (raw % 10n ** 18n) / 10n ** 14n;
  return `${whole}.${fraction.toString().padStart(4, '0')}`;
}
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: one Kamino Lend obligation, Jupiter Lend Borrow vault position or Jupiter Lend Earn deposit as the Dashboard
 * models it (`domain/solana-lending-positions.ts`), reduced to public facts: market, supplied and borrowed amounts with the protocol's own USD values,
 * base APR and Earn rewards apart, what can be withdrawn now, the protocol's own limits and risk ratio (never an Aave health factor) and freshness.
 * A value FloFi could not read stays null ("unavailable", never zero). No position address, identifier or prepared operation (a Repay all ceiling).
 */
const lendingKey = (view: LendingPositionView) => `${view.ref.chain}:${view.ref.protocol}:${view.ref.kind}:${view.ref.positionId}`;
function lendingFacts(view: LendingPositionView) {
  const amount = (entry: LendingPositionAmount, supplied: boolean) => ({ symbol: entry.symbol, tokenAddress: entry.mint, decimals: entry.decimals, units: entry.units,
    valueUsd: entry.valueUsd, [supplied ? 'supplyAprBps' : 'borrowAprBps']: entry.aprBps, ...supplied ? { rewardsAprBps: entry.rewardsAprBps, withdrawableUnits: entry.withdrawableUnits } : {} });
  return { protocol: view.ref.protocol, kind: view.ref.kind, marketId: view.marketId, market: view.label, supplied: view.supplied.map(entry => amount(entry, true)),
    borrowed: view.borrowed.map(entry => amount(entry, false)), collateralValue: view.collateralValue, debtValue: view.debtValue, borrowCapacity: view.borrowCapacity,
    risk: view.risk, healthFactor: 'NOT_APPLICABLE' as const, manageable: view.manageable, readOnly: view.readOnly, slot: view.slot, ratesObservedAt: view.ratesObservedAt,
    ratesSlot: view.ratesSlot };
}
export function positionsView(scans: readonly PositionScan[]) {
  return scans.map(scan => {
    // A lending position's SUPPLIED and VARIABLE_DEBT rows carry the same view: listed once per position, and each row names its index.
    const lending: LendingPositionView[] = [], keys: string[] = [];
    for (const p of scan.positions) if (p.lending && !keys.includes(lendingKey(p.lending))) { keys.push(lendingKey(p.lending)); lending.push(p.lending); }
    return { protocol: scan.protocol, network: scan.network, status: scan.status, observedAt: scan.observedAt, provenance: scan.provenance,
      ...scan.risk ? { risk: { healthFactor: wad(scan.risk.healthFactor), healthFactorWad: scan.risk.healthFactor, liquidationThresholdBps: scan.risk.liquidationThresholdBps } } : {},
      count: scan.positions.length,
      // An explicit allowlist of public facts: what the position holds and its range state; never prepared operations or position internals.
      positions: scan.positions.slice(0, 20).map(p => ({ type: p.type, ...p.locked ? { locked: true } : {}, ...p.collateralEnabled != null ? { collateralEnabled: p.collateralEnabled } : {},
        assets: p.assets.map(a => ({ symbol: tokenSymbol(a.symbol, a.address), tokenAddress: a.address, decimals: a.decimals, units: a.units, valueUsd: a.valuation?.usd ?? null })),
        ...p.liquidity ? { liquidity: { feeTier: p.liquidity.feeTier, rangeState: p.liquidity.rangeState, status: p.liquidity.status, lowerPrice: p.liquidity.lowerPrice,
          upperPrice: p.liquidity.upperPrice, currentPrice: p.liquidity.currentPrice, priceUnit: untrustedText(`${p.liquidity.price.quote}/${p.liquidity.price.base}`, 64) } } : {},
        // What its protocol's own program owes it. UNREAD is unknown, never none; IN_DEPOSIT is already in the balance.
        ...p.rewards ? { rewards: { state: p.rewards.state, ...p.rewards.state === 'READ' ? { count: p.rewards.items.length, items: p.rewards.items.slice(0, 5).map(item => ({ symbol: tokenSymbol(item.symbol, item.address), tokenAddress: item.address,
          decimals: item.decimals, units: item.units, ...item.recorded ? { atLeast: true } : {}, ...item.waiting ? { claimable: false } : {} })) } : {} } } : {},
        ...p.lending ? { lendingPosition: keys.indexOf(lendingKey(p.lending)) } : {} })),
      ...lending.length ? { lending: lending.slice(0, 20).map(lendingFacts) } : {},
      // What a lending scan could not cover or read (closed codes), never silence.
      ...scan.notices?.length ? { notices: scan.notices.slice(0, 10).map(notice => ({ code: notice.code })) } : {} };
  });
}

/** At most this many rows of each kind in the snapshot part of `get_portfolio`: a count always says how many there are. */
export const MAX_SUMMARY_ROWS = 20;
/**
 * The canonical snapshot over every consented wallet, for a host: the figures, allocation and gaps the FloFi app shows, computed by the same service
 * (`server/portfolio-service.ts`), never by this tool. Amounts are exact decimal strings in USD; null is unknown, never zero. A code here is for the client: `display`
 * (`financial-display.ts`) says the same to a person.
 */
export function portfolioSummaryView(snapshot: PortfolioSnapshot, left: SnapshotLeft = {}) {
  const groups = snapshotGroups(snapshot), { totals, allocation, coverage } = snapshot, headline = snapshotHeadline(snapshot, left), parts = snapshotParts(snapshot, left), fees = collectablePart(snapshot, left), walletLabel = (index: number) => shortAddress(snapshot.wallets[index]!.address);
  const share = (item: SnapshotShare) => ({ valueUsd: item.valueUsd, sharePercent: item.perMille / 10 });
  const token = (row: SnapshotRow) => ({ wallet: walletLabel(row.wallet), network: row.network, symbol: tokenSymbol(row.asset.symbol, row.asset.address), name: tokenName(row.asset.name), tokenAddress: row.asset.address,
    decimals: row.asset.decimals, displayUnits: row.displayUnits === undefined ? row.units : row.displayUnits, valueUsd: row.valueUsd, priceSource: row.price?.source ?? null, priceObservedAt: row.price?.observedAt ?? null,
    ...row.valueUsd === null ? { unpricedReason: row.unpriced ?? 'NO_PRICE' } : {} });
  const capped = (rows: readonly SnapshotRow[]) => ({ count: rows.length, items: rows.slice(0, MAX_SUMMARY_ROWS).map(row => ({ ...token(row), ...row.protocol ? { protocol: row.protocol } : {}, kind: row.kind, ...row.recorded ? { atLeast: true } : {}, ...row.waiting ? { claimable: false } : {} })) });
  return { available: true as const, observedAt: snapshot.observedAt, oldestObservedAt: snapshot.oldestObservedAt, mocked: snapshot.mocked,
    // `complete` is false when anything these totals cover was not read or priced, or a linked wallet is not in them: say "partial" beside the figure.
    totals: { netUsd: totals.netUsd, grossUsd: totals.grossUsd, walletUsd: totals.walletUsd, defiUsd: totals.defiUsd, debtUsd: totals.debtUsd, complete: headline.complete, leadingFigure: headline.kind,
      partsComplete: { walletUsd: parts.wallet.complete, defiUsd: parts.defi.complete, debtUsd: parts.debt.complete } },
    wallets: walletFigures(snapshot).map(({ wallet, assetsUsd, debtUsd, debtComplete, complete }) => ({ namespace: wallet.namespace, address: wallet.address, label: shortAddress(wallet.address), assetsUsd, debtUsd, debtComplete, complete })),
    allocation: { of: 'PRICED_ASSETS_BEFORE_DEBTS', byNetwork: allocation.byNetwork.map(item => ({ network: item.key, name: networkName(item.key), ...share(item) })),
      byAsset: allocation.byAsset.slice(0, MAX_SUMMARY_ROWS).map(item => ({ asset: item.key, symbol: tokenSymbol(item.label, null), ...share(item) })), assetsOmitted: Math.max(0, allocation.byAsset.length - MAX_SUMMARY_ROWS),
      byProtocol: allocation.byProtocol.map(item => ({ protocol: item.key, ...share(item) })) },
    // What can be used of the balances, before any network fee: one operation takes from one wallet on one network, so each item stands alone. `least` and `most` differ while something is not confirmed.
    availability: availabilityView(snapshot, left, walletLabel),
    risk: snapshot.risk.filter(risk => riskText(risk, 'EN') !== null).map(risk => ({ wallet: walletLabel(risk.wallet), network: risk.network, protocol: risk.protocol, healthFactor: risk.healthFactor, ltvBps: risk.ltvBps, liquidationLtvBps: risk.liquidationLtvBps })),
    // Apart from every total: what collecting would pay now, fees and the rewards of the protocols' own programs. `complete` false: some of them have no price, state only what was recorded, or could
    // not be read (`rewardsUnread`), so the sum is the least there is. Campaigns paid outside a protocol are not looked for.
    collectable: { inTotals: false, valueUsd: fees.usd, complete: fees.complete, ...capped(groups.collectable), ...unreadRewards(snapshot).length ? { rewardsUnread: unreadRewards(snapshot).slice(0, MAX_SUMMARY_ROWS).map(item => ({ wallet: walletLabel(item.wallet), network: item.network, protocol: item.protocol })) } : {} },
    // Read on chain and outside FloFi's list: the name is the token's own claim, and being listed makes nothing safe or executable.
    unverifiedTokens: { verified: false, ...capped(groups.unverified), notCounted: { reason: 'SUSPECTED_SPAM_OR_LOW_LIQUIDITY', count: coverage.suspectedSpamCount } },
    unpriced: capped(groups.unpriced),
    coverage: { networks: coverage.networks.map(network => ({ wallet: walletLabel(network.wallet), network: network.network, status: network.status, tokensOutsideList: network.discovery, observedAt: network.observedAt })),
      protocols: coverage.protocols.map(protocol => ({ wallet: walletLabel(protocol.wallet), network: protocol.network, protocol: protocol.protocol, status: protocol.status, ...protocol.debtUnknown ? { debtUnknown: true } : {}, ...protocol.notServed ? { notServed: true } : {}, observedAt: protocol.observedAt })),
      privateBalances: coverage.privateBalances } };
}

function availabilityView(snapshot: PortfolioSnapshot, left: SnapshotLeft, walletLabel: (index: number) => string) {
  const { complete, overview } = availablePart(snapshot, left), sources = overview.sources.filter(source => source.units !== 0n).toSorted((a, b) => { const [x, y] = [a.valueCents ?? -1n, b.valueCents ?? -1n]; return x === y ? 0 : x > y ? -1 : 1; });
  const asset = (key: string) => snapshot.rows.find(row => row.asset.key === key)?.asset, text = (units: bigint | null) => units === null ? null : units.toString();
  return { basis: 'ESTIMATE_BEFORE_NETWORK_FEE_AND_SIMULATION' as const, availableUsd: overview.availableUsd, complete, notConfirmed: overview.gaps,
    // Only what is held back: a part that is not here was not found, and `notConfirmed` says whether it was looked for.
    heldUsd: Object.fromEntries(HELD_PARTS.flatMap(part => signedCents(overview.heldUsd[part])! > 0n ? [[part, overview.heldUsd[part]]] : [])),
    // A token that shows another amount than the one that moves is stated as it is shown, as in `wallets`, and never in the units that move.
    count: sources.length, items: sources.slice(0, MAX_SUMMARY_ROWS).map(source => { const own = source.shown === undefined, none = source.most === 0n ? '0' : null; return { wallet: walletLabel(source.wallet), network: source.network, symbol: tokenSymbol(source.asset.symbol, source.asset.address), tokenAddress: source.asset.address, decimals: source.asset.decimals,
      balanceUnits: own ? text(source.units) : source.shown, availableUnits: own ? text(source.free) : none, least: text(source.least), most: own ? text(source.most) : none, availableUsd: source.freeCents === null ? null : centsText(source.freeCents),
      held: Object.fromEntries(HELD_PARTS.flatMap(part => source.held[part] > 0n ? [[part, own ? source.held[part].toString() : source.shown]] : [])), ...source.gap ? { notConfirmed: source.gap } : {}, observedAt: source.observedAt }; }),
    inTransit: overview.inTransit.slice(0, MAX_SUMMARY_ROWS).map(item => { const known = asset(item.asset); return { wallet: walletLabel(item.wallet), from: item.from, to: item.to, units: item.units, ...known ? { symbol: tokenSymbol(known.symbol, known.address), decimals: known.decimals } : { assetKey: item.asset } }; }) };
}

/** Recent runs of the linked wallets, newest first, with each run's canonical lifecycle and conversational state. A failed read is INCOMPLETE. */
export async function historyView(runtime: McpRuntime, owners: readonly McpWalletOwner[]) {
  if (!runtime.history) return { available: false as const, reason: 'HISTORY_NOT_AVAILABLE_IN_THIS_DEPLOYMENT', items: [], complete: false };
  const pages = await Promise.all(owners.map(async owner => ({ owner, page: await runtime.history!(owner.address, null) })));
  const failed = pages.filter(p => !p.page.ok);
  const items = pages.flatMap(p => p.page.ok ? p.page.value.items.map(run => ({ wallet: label(p.owner), run })) : [])
    .sort((a, b) => String(b.run.updatedAt).localeCompare(String(a.run.updatedAt))).slice(0, 25)
    .map(({ wallet, run }) => {
      const lifecycle = canonicalRunLifecycle({ status: run.status, hasEvidence: run.hasEvidence, errorCode: run.errorCode ?? null,
        needsObservation: run.needsObservation === true, attentionRequired: run.attentionRequired === true });
      // A summary carries no attempts: "not started / waiting for the wallet" cannot be told apart from an in-flight request here.
      const state = lifecycle.status === 'NOT_STARTED' || lifecycle.status === 'AUTHORIZATION_PENDING'
        ? conversationState('STATUS_UNKNOWN', 'READ_GET_EXECUTION_STATUS') : executionState(lifecycle);
      return { executionId: run.runId, flow: run.flow, status: run.status, wallet, updatedAt: run.updatedAt, hasEvidence: run.hasEvidence, lifecycle,
        conversationState: state };
    });
  const more = pages.some(p => p.page.ok && p.page.value.next !== null);
  return { available: true as const, items, complete: failed.length === 0, ...failed.length ? { unreadWallets: failed.map(p => label(p.owner)),
    note: 'Some wallets could not be read now; their history is UNKNOWN (not empty). Try again.' } : {},
    ...more ? { olderRuns: 'Only the most recent runs are listed here; get_execution_status reads any listed or known execution id.' } : {} };
}
