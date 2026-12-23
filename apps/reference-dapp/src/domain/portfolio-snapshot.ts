// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (A02, A03): the one portfolio contract Web chat, Dashboard, Telegram and MCP read. It is composed on the server from
 * the existing balance and position readers (`server/portfolio-service.ts`) for wallets the CALLER already authorized; nothing here resolves a wallet.
 *
 *   grossUsd = walletUsd + defiUsd      netUsd = grossUsd − debtUsd
 *
 * Every amount is an exact decimal string at cents. A balance that could not be read and a price that is missing are never zero: the row stays, with its
 * reason, and the totals say they are partial. `netUsd` is null while a debt is unpriced, a lending scan failed or a lending protocol of a network it reads is
 * switched off in this deployment, because it would overstate the person's money. Figures of this contract never reach an AI model.
 *
 * The aggregation (`buildPortfolioSnapshot`, below) is pure and lives here too: the composer reads and prices, this file adds up. What counts:
 *   walletUsd  LIQUID rows           defiUsd  SUPPLIED and LIQUIDITY rows           debtUsd  DEBT rows, never an asset
 *   never      RECEIPT, COLLECTABLE_FEE and REWARD rows, and any row marked SUSPECTED_SPAM or LOW_LIQUIDITY: listed and counted in `coverage`, with no value
 */
import { centsText, perMilleShares, signedCents, valueCents } from './portfolio-intelligence.ts';
import { shortAddress } from './wallet-portfolio.ts';
import { networkIdentity } from './network-registry.ts';

export type SnapshotWallet = { readonly namespace: 'eip155' | 'solana' | 'bip122'; readonly address: string;
  /** Whether the caller proved the wallet (or linked it to the account): positions are read only for such wallets. */ readonly verified: boolean;
  /** Connected in this browser, or linked to the account and not connected here. */ readonly origin: 'CONNECTED' | 'ACCOUNT' };
/**
 * LIQUID: a wallet balance. RECEIPT: a wallet token that represents a position (or a debt) another row may already hold: listed without a price or a value
 * (its reason reads NO_PRICE), never added to a total, and never called thin or spam for its own market: it makes the snapshot incomplete instead.
 * COLLECTABLE_FEE: what collecting a liquidity position's fees would pay now: listed with its value, NOT part of `defiUsd` or `grossUsd` (it is not in the
 * position's principal, and part of what a Uniswap position owes may be principal withdrawn earlier). REWARD is treated the same way.
 */
export type SnapshotKind = 'LIQUID' | 'RECEIPT' | 'SUPPLIED' | 'LIQUIDITY' | 'DEBT' | 'COLLECTABLE_FEE' | 'REWARD';
export type SnapshotUnpriced = 'NO_PRICE' | 'PRICES_UNAVAILABLE' | 'BALANCE_UNAVAILABLE' | 'DISPLAY_BASIS_UNSUPPORTED' | 'LOW_LIQUIDITY' | 'SUSPECTED_SPAM';
export type SnapshotPriceSource = 'CHAINLINK' | 'COINGECKO' | 'PROTOCOL_ORACLE' | 'FIXTURE';
/** How FloFi learned the wallet holds it. INDEXER rows are re-read on chain before they are shown. */
export type SnapshotDiscovery = 'CATALOG' | 'ONCHAIN_ACCOUNTS' | 'INDEXER' | 'POSITION';
export type SnapshotAsset = { /** `<network key>:<lowercase address | mint | 'native'>`: identity, never the symbol. */ readonly key: string;
  /** Groups the same issuer asset across networks (`USDC`, `ETH`…), only for identities FloFi's registry knows; otherwise equal to `key`. */ readonly group: string;
  readonly address: string | null; readonly symbol: string; readonly name: string | null; readonly decimals: number; readonly logo: string | null };
export type SnapshotRow = {
  /** Index into `wallets`. */ readonly wallet: number;
  /** Key of `domain/network-registry.ts` ('ethereum', 'base', 'arbitrum-one', 'solana', 'robinhood', 'bitcoin'). */ readonly network: string;
  readonly kind: SnapshotKind;
  readonly protocol: string | null;
  /** The position this row belongs to (rows of one position share it), or null for a wallet balance. */ readonly positionId: string | null;
  readonly asset: SnapshotAsset;
  /** Base units; null when they could not be read. */ readonly units: string | null;
  /**
   * What to SHOW for the balance, in base units, when the asset's own rules make it differ from `units` (a Stock Token's underlying shares, a Token-2022
   * scaled or accrued amount); null: the balance cannot be shown safely. Absent: show `units`. Values always come from `units`.
   */ readonly displayUnits?: string | null;
  readonly price: { readonly usd: string; readonly source: SnapshotPriceSource; readonly observedAt: string } | null;
  readonly valueUsd: string | null;
  readonly unpriced: SnapshotUnpriced | null;
  readonly discovery: SnapshotDiscovery;
  /** Whether FloFi's execution catalog holds this exact asset. Discovery never makes an asset executable. */ readonly catalog: boolean;
  /** Percent APY of a lending row, as read from the protocol; null when it was not read. Aave: the supply (or, on a DEBT row, borrow) rate compounded per
   * second. Kamino and Jupiter Lend state an APR: this is the APY FloFi derives from it everywhere (`solanaLendingApyBps`), rewards never added. */ readonly apyPercent: string | null;
  /** The whole rate of a deposit whose protocol pays its rewards into the same position (Jupiter Lend Earn), by the conversion a yield market's rate uses. Absent: `apyPercent` is all there is. */ readonly apyRewardedPercent?: string;
  /** A liquidity position only, as its pool stood when it was read: whether the current price is inside the position's range. Null or absent: it was not read. */
  readonly rangeState?: 'IN_RANGE' | 'BELOW_RANGE' | 'ABOVE_RANGE' | null;
};
export type SnapshotNetworkCoverage = { readonly wallet: number; readonly network: string;
  readonly status: 'COMPLETE' | 'PARTIAL' | 'UNAVAILABLE' | 'NOT_ENABLED';
  /** Tokens outside the catalog: COMPLETE, PARTIAL, or why they were not looked for. */ readonly discovery: 'COMPLETE' | 'PARTIAL' | 'NOT_CONFIGURED' | 'UNSUPPORTED' | 'UNAVAILABLE';
  readonly observedAt: string | null; readonly code: string | null };
export type SnapshotProtocolCoverage = { readonly wallet: number; readonly network: string; readonly protocol: string;
  readonly status: 'COMPLETE' | 'PARTIAL' | 'UNAVAILABLE' | 'UNSUPPORTED' | 'WALLET_UNVERIFIED'; readonly observedAt: string | null;
  /** True when a debt on this protocol could exist and was not read: `netUsd` is withheld because of it. */ readonly debtUnknown?: boolean;
  /**
   * With UNSUPPORTED only: the protocol does run on that network, whose balances were asked for, and this deployment has its reads switched off. Whatever the
   * wallet holds there is in no total, so `complete` is false. Absent on UNSUPPORTED: there is nothing to read (no such market, or a network that is off).
   */ readonly notServed?: boolean };
export type SnapshotRisk = { readonly wallet: number; readonly network: string; readonly protocol: string; readonly positionId: string | null;
  /** Aave only, as a decimal with 4 places, rounded down ("1.8042"). Never derived for another protocol. */ readonly healthFactor: string | null;
  readonly ltvBps: number | null; readonly liquidationLtvBps: number | null };
export type SnapshotShare = { readonly key: string; readonly label: string; readonly valueUsd: string; /** Of the priced gross assets, in thousandths. */ readonly perMille: number };
export type SnapshotTotals = { readonly grossUsd: string | null; readonly walletUsd: string | null; readonly defiUsd: string | null; readonly debtUsd: string | null;
  /** Signed. */ readonly netUsd: string | null;
  /** Every network, protocol and price the snapshot covers was read. False means the totals are a lower bound (gross) or withheld (net). */ readonly complete: boolean };
export type PortfolioSnapshot = {
  readonly format: 'flofi.portfolio-snapshot.v1';
  readonly observedAt: string; /** The oldest observation any figure rests on. */ readonly oldestObservedAt: string | null;
  readonly wallets: readonly SnapshotWallet[];
  readonly rows: readonly SnapshotRow[];
  readonly totals: SnapshotTotals;
  readonly allocation: { readonly byNetwork: readonly SnapshotShare[]; readonly byAsset: readonly SnapshotShare[]; readonly byProtocol: readonly SnapshotShare[];
    readonly byWallet: readonly SnapshotShare[] };
  readonly risk: readonly SnapshotRisk[];
  readonly coverage: { readonly networks: readonly SnapshotNetworkCoverage[]; readonly protocols: readonly SnapshotProtocolCoverage[];
    /** Rows that should count and have no value (with their reason). Rows marked SUSPECTED_SPAM or LOW_LIQUIDITY are the second count, not this one. */
    readonly unpricedCount: number; readonly suspectedSpamCount: number;
    /** Always stated: Cloak balances live only in the person's unlocked browser and are never part of a server snapshot. */ readonly privateBalances: 'NOT_INCLUDED' };
  readonly mocked: boolean;
};
export type PortfolioSnapshotResult = { readonly ok: true; readonly snapshot: PortfolioSnapshot } | { readonly ok: false; readonly code: string };
/**
 * What the browser asks its own server for (`/api/dashboard/snapshot`): the wallets connected on this page. The server adds the wallets this session proved or its
 * account holds, decides alone which are verified, and never takes that from the browser. `accessToken`: the account's own, only to prove a FloFi Bitcoin wallet.
 */
export type WebPortfolioRequest = { readonly evm: string | null; readonly solana: string | null; readonly bitcoin: string | null; readonly accessToken?: string | null;
  readonly settled?: boolean };
/** `omittedWallets`: account wallets beyond the limit of one snapshot, so a surface can say that they are not in it. `bitcoin`: NOT_PROVEN means it was left out. */
export type WebPortfolioResult = { readonly ok: true; readonly snapshot: PortfolioSnapshot; readonly omittedWallets: number; readonly bitcoin: 'READ' | 'NOT_PROVEN' | 'NONE' }
  | { readonly ok: false; readonly code: string };

// ── Aggregation (pure) ──────────────────────────────────────────────────────────────────────────────────────────────────────────
/** A row before its value: the price it takes (or why it has none). `valueUsd` is always computed here, exactly, from `units` and that price. */
export type SnapshotRowInput = Omit<SnapshotRow, 'valueUsd'>;
/**
 * One protocol read of one wallet. `lending`: it can hold a debt. `gap`: NONE when all of it was read; LIMITED when a known class of positions was not searched
 * (stated by the reader, `KAMINO_LEND_DISCOVERY_VANILLA_IDS_ONLY`) or only rates are missing, so nothing seen was left out; MISSING when something was not read,
 * with UNSUPPORTED too: a protocol FloFi knows on that network and this deployment does not read is not the same as no such market there.
 */
export type SnapshotProtocolRead = Omit<SnapshotProtocolCoverage, 'debtUnknown' | 'notServed'> & { readonly lending: boolean; readonly gap: 'NONE' | 'LIMITED' | 'MISSING' };
export type SnapshotInput = { readonly observedAt: string; readonly wallets: readonly SnapshotWallet[]; readonly rows: readonly SnapshotRowInput[];
  readonly networks: readonly SnapshotNetworkCoverage[]; readonly protocols: readonly SnapshotProtocolRead[]; readonly risk: readonly SnapshotRisk[]; readonly mocked: boolean };

/** Reserves (over all its pools, as the price source states them) below which a token outside the catalog is not counted: its price is whoever last traded it. */
export const DISCOVERY_LIQUIDITY_FLOOR_USD = 10_000;
/**
 * Whether a token outside FloFi's catalog may count, once priced: null (it may), or the mark that keeps it listed and out of every total.
 *   SUSPECTED_SPAM  no price, and text that lures or copies a known asset
 *   LOW_LIQUIDITY   a price backed by less than the floor, by an unstated amount, or by less than the balance it would value (nobody could pay it out)
 * `receipt`: a RECEIPT counts in no total whatever its market is, and a vault share is redeemed, not sold: a thin pool of it says nothing about the deposit.
 */
export function discoveredTokenMark(token: { readonly suspicious: boolean; readonly priced: boolean; readonly units: string | null; readonly decimals: number;
  readonly priceUsd: string | null; readonly reserveUsd: number | null; readonly receipt?: boolean }): 'SUSPECTED_SPAM' | 'LOW_LIQUIDITY' | null {
  if (!token.priced || token.priceUsd === null) return token.suspicious ? 'SUSPECTED_SPAM' : null;
  if (token.receipt) return null;
  const reserve = token.reserveUsd, cents = token.units === null ? 0n : valueCents(token.units, token.decimals, token.priceUsd);
  if (reserve === null || !Number.isFinite(reserve) || reserve < DISCOVERY_LIQUIDITY_FLOOR_USD) return 'LOW_LIQUIDITY';
  return cents === null || cents > BigInt(Math.floor(reserve)) * 100n ? 'LOW_LIQUIDITY' : null;
}

const MARKED: ReadonlySet<SnapshotUnpriced | null> = new Set(['SUSPECTED_SPAM', 'LOW_LIQUIDITY']);
export const markedRow = (row: Pick<SnapshotRow, 'unpriced'>): boolean => MARKED.has(row.unpriced);
/** The part of the totals a row belongs to, or null (listed only). */
export const countedAs = (row: Pick<SnapshotRow, 'kind' | 'unpriced'>): 'WALLET' | 'DEFI' | 'DEBT' | null => markedRow(row) ? null
  : row.kind === 'LIQUID' ? 'WALLET' : row.kind === 'SUPPLIED' || row.kind === 'LIQUIDITY' ? 'DEFI' : row.kind === 'DEBT' ? 'DEBT' : null;

function valued(row: SnapshotRowInput): SnapshotRow {
  if (MARKED.has(row.unpriced)) return { ...row, price: null, valueUsd: null };
  if (row.units === null) return { ...row, price: null, valueUsd: null, unpriced: 'BALANCE_UNAVAILABLE' };
  // An empty side of a position is exactly nothing, whatever its token is worth.
  if (/^0+$/.test(row.units)) return { ...row, valueUsd: '0.00', unpriced: null };
  if (row.unpriced !== null) return { ...row, price: null, valueUsd: null };
  const cents = row.price ? valueCents(row.units, row.asset.decimals, row.price.usd) : null;
  return cents === null ? { ...row, price: null, valueUsd: null, unpriced: 'NO_PRICE' } : { ...row, valueUsd: centsText(cents) };
}
const centsOf = (row: SnapshotRow) => signedCents(row.valueUsd) ?? 0n;
const sumOf = (rows: readonly SnapshotRow[]) => rows.reduce((total, row) => total + centsOf(row), 0n);
/** Shares of the priced gross assets by one key, largest first, adding up to 1000. A row worth nothing has no share. */
function shares(rows: readonly SnapshotRow[], of: (row: SnapshotRow) => { readonly key: string; readonly label: string }): readonly SnapshotShare[] {
  const groups = new Map<string, { readonly label: string; cents: bigint }>();
  for (const row of rows) {
    const { key, label } = of(row), group = groups.get(key);
    if (group) group.cents += centsOf(row); else groups.set(key, { label, cents: centsOf(row) });
  }
  const ordered = [...groups].filter(([, group]) => group.cents > 0n)
    .sort(([a, x], [b, y]) => x.cents === y.cents ? a < b ? -1 : a > b ? 1 : 0 : x.cents > y.cents ? -1 : 1);
  const perMille = perMilleShares(ordered.map(([, group]) => group.cents));
  return ordered.map(([key, { label, cents }], i) => ({ key, label, valueUsd: centsText(cents), perMille: perMille[i]! }));
}
/** The oldest ISO time given, or null. */
const oldest = (times: readonly (string | null)[]): string | null => times.reduce<string | null>((min, time) => time !== null && (min === null || Date.parse(time) < Date.parse(min)) ? time : min, null);

/**
 * The snapshot of what was read. Exact cents (bigint) throughout. A part that adds up to nothing is "0.00" only when everything it covers was read and has a
 * price; otherwise it is null, because zero would be a guess: a failed search for tokens outside the catalog is as much a gap as a failed network.
 */
export function buildPortfolioSnapshot(input: SnapshotInput): PortfolioSnapshot {
  const rows = input.rows.map(valued), part = (name: 'WALLET' | 'DEFI' | 'DEBT') => rows.filter(row => countedAs(row) === name);
  const wallet = part('WALLET'), defi = part('DEFI'), debt = part('DEBT');
  const notServed = (protocol: SnapshotProtocolRead) => protocol.status === 'UNSUPPORTED' && protocol.gap === 'MISSING';
  const covered = input.networks.filter(network => network.status !== 'NOT_ENABLED'), scans = input.protocols.filter(protocol => protocol.status !== 'UNSUPPORTED' || notServed(protocol));
  // UNVERIFIED, failed and switched-off scans are gaps too: a debt there is possible and unread. A scan that only skipped a known class of positions is not: a
  // whole position it did not search (its collateral and its debt together) can only leave the net too low.
  const gap = (protocol: SnapshotProtocolRead) => protocol.status === 'UNAVAILABLE' || protocol.status === 'WALLET_UNVERIFIED' || protocol.gap === 'MISSING';
  const debtUnknown = (protocol: SnapshotProtocolRead) => protocol.lending && gap(protocol);

  // A search that was tried and failed is an outage; one never possible (no source, no key) is this deployment's stated limit, and the zero is of what it reads.
  const networkRead = (network: SnapshotNetworkCoverage) => network.status === 'COMPLETE' && network.discovery !== 'PARTIAL' && network.discovery !== 'UNAVAILABLE';
  const walletRead = covered.length > 0 && covered.every(networkRead), defiRead = scans.length > 0 && !scans.some(gap);
  const total = (list: readonly SnapshotRow[], read: boolean) => { const cents = sumOf(list); return cents > 0n ? centsText(cents) : read && list.every(row => row.valueUsd !== null) ? '0.00' : null; };
  const walletUsd = total(wallet, walletRead), defiUsd = total(defi, defiRead);
  const known = [...wallet, ...defi].filter(row => row.valueUsd !== null), knownCents = sumOf(known);
  // Worth nothing so far: gross is zero only when both parts are (or the wallets have no protocol to read at all, as Bitcoin).
  const grossUsd = knownCents > 0n ? centsText(knownCents) : walletUsd === '0.00' && (defiUsd === '0.00' || !scans.length) ? '0.00' : null;
  const unreadDebt = input.protocols.some(debtUnknown), unpricedDebt = debt.some(row => row.valueUsd === null);
  const debtUsd = total(debt, !unreadDebt);
  const netUsd = grossUsd === null || unreadDebt || unpricedDebt ? null : centsText(signedCents(grossUsd)! - sumOf(debt));

  const unpriced = [...wallet, ...defi, ...debt].filter(row => row.valueUsd === null);
  const complete = walletRead && scans.every(protocol => protocol.status === 'COMPLETE') && !unpriced.length &&
    // A receipt no reader here opens stands for money that is in no total.
    !rows.some(row => row.kind === 'RECEIPT' && !markedRow(row));
  const label = (row: SnapshotRow) => networkIdentity(row.network)?.name ?? row.network;
  return {
    format: 'flofi.portfolio-snapshot.v1', observedAt: input.observedAt,
    oldestObservedAt: oldest([...input.networks.map(network => network.observedAt), ...input.protocols.map(protocol => protocol.observedAt), ...rows.map(row => row.valueUsd === null ? null : row.price?.observedAt ?? null)]),
    wallets: input.wallets, rows, totals: { grossUsd, walletUsd, defiUsd, debtUsd, netUsd, complete },
    allocation: {
      byNetwork: shares(known, row => ({ key: row.network, label: label(row) })),
      byAsset: shares(known, row => ({ key: row.asset.group, label: row.asset.group === row.asset.key ? row.asset.symbol : row.asset.group })),
      // Balances held in the wallet are one share of their own, so the shares are of the whole gross.
      byProtocol: shares(known, row => row.protocol === null ? { key: 'WALLET', label: 'Wallet' } : { key: row.protocol, label: row.protocol }),
      byWallet: shares(known, row => { const { namespace, address } = input.wallets[row.wallet]!; return { key: `${namespace}:${address}`, label: shortAddress(address) }; }),
    },
    risk: input.risk,
    coverage: { networks: input.networks,
      protocols: input.protocols.map(protocol => { const { wallet: index, network, protocol: name, status, observedAt } = protocol;
        return { wallet: index, network, protocol: name, status, observedAt, ...debtUnknown(protocol) ? { debtUnknown: true } : {}, ...notServed(protocol) ? { notServed: true } : {} }; }),
      unpricedCount: unpriced.length, suspectedSpamCount: rows.filter(markedRow).length, privateBalances: 'NOT_INCLUDED' },
    mocked: input.mocked,
  };
}
