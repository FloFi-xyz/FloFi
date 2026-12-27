// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (A07): what a portfolio snapshot says to a person, once, for the Portfolio page and for an MCP host: which figure leads and whether it
 * is whole, what each wallet holds, what could not be read (named by network and protocol), what this deployment does not look for, and why an asset has no value.
 *
 * Pure: it reads and prices nothing and returns no code. A sentence is an English catalog key with its values (`Said`; Portuguese in `i18n/pt-portfolio-page.ts`), so both
 * languages say the same thing. Names that come from a token's contract are only ever values. No figure or name here may reach an AI model of FloFi's.
 */
import { networkIdentity } from './network-registry.ts';
import { centsText, signedCents } from './portfolio-intelligence.ts';
import { countedAs, markedRow, type PortfolioSnapshot, type SnapshotNetworkCoverage, type SnapshotProtocolCoverage, type SnapshotRisk, type SnapshotRow, type SnapshotUnpriced, type SnapshotWallet } from './portfolio-snapshot.ts';
import { balanceOverview, HELD_PARTS, type BalanceOverview, type HeldPart } from './spendable-balance.ts';
import { formatUsdValue, shortAddress, type PortfolioLanguage } from './wallet-portfolio.ts';

export type Said = { readonly text: string; readonly values: readonly string[] };
const said = (text: string, ...values: string[]): Said => ({ text, values });

/** Every sentence this module can return, for the catalog's test: `{0}` is a list of names unless the sentence says otherwise. */
export const SNAPSHOT_TEXT = Object.freeze({
  rewardsUnread: 'The rewards of these positions could not be read: {0}.',
  collectableMore: 'These positions may have more to collect than FloFi could read: {0}.',
  nothingPriced: 'No total is shown because nothing that was read has a verified price.',
  assetsUnpriced: 'No total is shown because these assets have no verified price: {0}.',
  balancesUnread: 'No total is shown because balances could not be read: {0}.',
  tokensUnread: 'No total is shown because tokens outside FloFi’s list could not all be checked: {0}.',
  positionsUnread: 'No total is shown because DeFi positions could not all be read: {0}.',
  nothingRead: 'No total is shown because FloFi reads no network of these wallets right now.',
  debtUnread: 'Net worth is not shown because debts could not be read: {0}.',
  debtUnverified: 'Net worth is not shown because debts are read only for wallets you verified or linked. Not verified: {0}.',
  debtUnpriced: 'Net worth is not shown because a debt has no price: {0}.',
  networks: 'Balances could not be read: {0}.',
  networksPartly: 'Some token balances could not be read: {0}.',
  tokensPartly: 'Tokens outside FloFi’s list could not all be checked: {0}.',
  protocols: 'DeFi positions could not be read: {0}.',
  protocolsPartly: 'DeFi positions were read only in part: {0}.',
  protocolsOff: 'FloFi does not read these protocols right now, so a deposit or a debt there is missing: {0}.',
  unverified: 'DeFi positions are read only for wallets you verified or linked. Not verified: {0}.',
  receipts: 'These tokens stand for a position FloFi does not read, so their value is not counted: {0}.',
  networksOff: 'FloFi does not read these networks right now: {0}.',
  tokensOff: 'On these networks FloFi looks only for the tokens on its own list: {0}.',
  health: 'Health factor {0}. Liquidation starts below 1.',
  ltv: 'Loan to value {0}, with liquidation from {1}.',
  ltvAlone: 'Loan to value {0}.',
  noLimit: 'The limit could not be read.',
  omittedOne: '1 more wallet of your account is not in these figures.',
  omittedMany: '{0} more wallets of your account are not in these figures.',
  bitcoinUnproven: 'Your Bitcoin wallet is not in these figures: it could not be checked now.',
  bitcoinUnknown: 'FloFi could not check now whether your account has a Bitcoin wallet. If it does, it is not in these figures.',
  bitcoinOther: 'Another Bitcoin wallet of your account is not in these figures.',
  bitcoinOthers: '{0} other Bitcoin wallets of your account are not in these figures.',
  // BUILD-FLOFI-UFA-002: why what can be used is not known whole
  holdsUnread: 'Open operations not checked.',
  holdsUnverified: 'Verify or link this wallet: {0}.',
  unsettled: 'An operation is still being confirmed.',
  ownRules: 'Not confirmed: {0}.',
  bitcoinSpendable: 'Spendable bitcoin not read.',
  availableUnpriced: 'Some balances have no verified price and are not in this figure.',
});
/** What keeps a part of a balance from being used, in a word or two beside its value. */
export const HELD_LABEL = Object.freeze({ reserved: 'Reserved', networkFees: 'Network fees', frozen: 'Frozen', protected: 'Protected', unusable: 'Outside FloFi', unknown: 'Not confirmed' } as const satisfies Record<HeldPart, string>);
/** Why an asset has no value, as a person reads it beside the asset. */
export const UNPRICED_TEXT = Object.freeze({
  NO_PRICE: 'No verified price', PRICES_UNAVAILABLE: 'Price could not be read now', BALANCE_UNAVAILABLE: 'Balance could not be read',
  DISPLAY_BASIS_UNSUPPORTED: 'This token changes its own balances, so no value is calculated', LOW_LIQUIDITY: 'Too little market to trust its price', SUSPECTED_SPAM: 'Suspected spam',
} as const satisfies Record<SnapshotUnpriced, string>);

/** A signed USD amount as FloFi writes one; an exact zero is "$0.00" (a holding too small for a cent is `formatUsdValue`'s "< $0.01"). A missing one is a dash. */
export function moneyText(value: string | null, language: PortfolioLanguage): string {
  const cents = signedCents(value);
  if (cents === null) return '—';
  if (cents === 0n) return language === 'PT' ? 'US$ 0,00' : '$0.00';
  return `${cents < 0n ? '−' : ''}${formatUsdValue(centsText(cents < 0n ? -cents : cents), language)}`;
}
export const networkName = (key: string): string => networkIdentity(key)?.name ?? key;
/** What the caller knows about the wallets that are not in the snapshot: any of them makes its figures partial (`walletsLeft` decides that, for every surface). */
export type SnapshotLeft = { /** Account wallets beyond the limit of one snapshot. */ readonly omittedWallets?: number; /** The account's Bitcoin wallet is known and could not be proved now. */ readonly bitcoinUnproven?: boolean;
  /** Nobody could say whether the account has a Bitcoin wallet. */ readonly bitcoinUnknown?: boolean; /** Bitcoin wallets of the account beyond the one a snapshot reads. */ readonly otherBitcoin?: number };
/** The wallets of the person that are not in the figures, in words. Empty is the only state in which they can be complete. */
export function walletsLeft({ omittedWallets = 0, bitcoinUnproven, bitcoinUnknown, otherBitcoin = 0 }: SnapshotLeft): readonly Said[] {
  const counted = (count: number, one: string, many: string) => count > 1 ? [said(many, String(count))] : count === 1 ? [said(one)] : [];
  return [...counted(omittedWallets, SNAPSHOT_TEXT.omittedOne, SNAPSHOT_TEXT.omittedMany), ...bitcoinUnproven ? [said(SNAPSHOT_TEXT.bitcoinUnproven)] : [], ...bitcoinUnknown ? [said(SNAPSHOT_TEXT.bitcoinUnknown)] : [],
    ...counted(otherBitcoin, SNAPSHOT_TEXT.bitcoinOther, SNAPSHOT_TEXT.bitcoinOthers)];
}
export type SnapshotHeadline = {
  /** NET: assets minus debts. ASSETS: the net is withheld, so the assets lead and `why` says what is missing. NONE: no figure at all. */ readonly kind: 'NET' | 'ASSETS' | 'NONE';
  readonly usd: string | null; readonly complete: boolean; readonly why: Said | null };

const list = (names: readonly string[]) => [...new Set(names)].join(', ');
/** The first of a list that can be as long as the tokens strangers sent, the ones of FloFi's list before the others. */
const FEW = 3, few = (rows: readonly SnapshotRow[], named: (rows: readonly SnapshotRow[]) => readonly string[]) => {
  const names = [...new Set(named(rows.toSorted((a, b) => Number(b.catalog) - Number(a.catalog))))];
  return names.slice(0, FEW).join(', ') + (names.length > FEW ? ', …' : '');
};
const placeOf = (protocol: Pick<SnapshotProtocolCoverage, 'protocol' | 'network'>) => `${protocol.protocol} · ${networkName(protocol.network)}`;
const walletName = (wallet: SnapshotWallet) => shortAddress(wallet.address);
/** `name` alone when every wallet of that kind is concerned, else with the ones that are. */
function concerned<T extends { readonly wallet: number }>(snapshot: PortfolioSnapshot, items: readonly T[], all: readonly T[], nameOf: (item: T) => string): string[] {
  const names = [...new Set(items.map(nameOf))];
  return names.map(name => {
    const own = [...new Set(items.filter(item => nameOf(item) === name).map(item => item.wallet))], peers = new Set(all.filter(item => nameOf(item) === name).map(item => item.wallet));
    return own.length === peers.size ? name : `${name} (${own.map(index => walletName(snapshot.wallets[index]!)).join(', ')})`;
  });
}
const byValue = (a: SnapshotRow, b: SnapshotRow) => { const difference = (signedCents(b.valueUsd) ?? -1n) - (signedCents(a.valueUsd) ?? -1n); return difference > 0n ? 1 : difference < 0n ? -1 : 0; };

const discoveryGap = (network: SnapshotNetworkCoverage) => (network.status === 'COMPLETE' || network.status === 'PARTIAL') && (network.discovery === 'PARTIAL' || network.discovery === 'UNAVAILABLE');
const networkOf = (network: SnapshotNetworkCoverage) => networkName(network.network);
/** Whether all of a protocol the wallet can use was read. One that has no such market there, or is on a network that is off, is nothing to read. */
const protocolRead = (protocol: SnapshotProtocolCoverage) => protocol.status === 'COMPLETE' || protocol.status === 'UNSUPPORTED' && !protocol.notServed;
/** The protocols that lend, as their scans name them (`LENDING_PROTOCOLS`, `server/defi-positions.ts`; a test holds the two lists together). */
export const LENDING_NAMES: ReadonlySet<string> = new Set(['Aave V3', 'Kamino Lend', 'Jupiter Lend']);
/** Whether every debt that could be there was looked for. A lending scan that was only partial did not look everywhere, and a whole loan can be in what it left out. */
const debtSearched = (protocols: readonly SnapshotProtocolCoverage[]) => !protocols.some(protocol => protocol.debtUnknown || protocol.status === 'PARTIAL' && LENDING_NAMES.has(protocol.protocol));

/** Why the net is withheld (`totals.netUsd` null): the first thing that would have to change. */
export function netWithheld(snapshot: PortfolioSnapshot): Said {
  const unread = snapshot.coverage.protocols.filter(protocol => protocol.debtUnknown), failed = unread.filter(protocol => protocol.status !== 'WALLET_UNVERIFIED');
  if (failed.length) return said(SNAPSHOT_TEXT.debtUnread, concerned(snapshot, failed, snapshot.coverage.protocols, placeOf).join(', '));
  if (unread.length) return said(SNAPSHOT_TEXT.debtUnverified, list(unread.map(protocol => walletName(snapshot.wallets[protocol.wallet]!))));
  const named = (rows: readonly SnapshotRow[]) => rows.map(row => `${row.asset.symbol} · ${networkName(row.network)}`), debts = snapshot.rows.filter(row => row.kind === 'DEBT' && row.valueUsd === null);
  if (debts.length) return said(SNAPSHOT_TEXT.debtUnpriced, list(named(debts)));
  // Nothing has a value. A price is blamed only when an asset whose balance was read has none; otherwise something was not read, and it is named.
  const { networks, protocols } = snapshot.coverage, assets = snapshot.rows.filter(row => countedAs(row) === 'WALLET' || countedAs(row) === 'DEFI'), unstated = assets.filter(row => row.unpriced === 'BALANCE_UNAVAILABLE');
  const unpriced = assets.filter(row => row.valueUsd === null && row.unpriced !== 'BALANCE_UNAVAILABLE');
  if (unpriced.length) return unpriced.length === assets.length ? said(SNAPSHOT_TEXT.nothingPriced) : said(SNAPSHOT_TEXT.assetsUnpriced, few(unpriced, named));
  const balances = [...concerned(snapshot, networks.filter(network => network.status === 'UNAVAILABLE' || network.status === 'PARTIAL'), networks, networkOf), ...named(unstated)];
  if (balances.length) return said(SNAPSHOT_TEXT.balancesUnread, list(balances));
  const tokens = networks.filter(discoveryGap), scans = protocols.filter(protocol => !protocolRead(protocol));
  if (tokens.length) return said(SNAPSHOT_TEXT.tokensUnread, concerned(snapshot, tokens, networks, networkOf).join(', '));
  return scans.length ? said(SNAPSHOT_TEXT.positionsUnread, concerned(snapshot, scans, protocols, placeOf).join(', ')) : said(SNAPSHOT_TEXT.nothingRead);
}
/** The figure that leads and its state, which belong side by side wherever they are shown. */
export function snapshotHeadline(snapshot: PortfolioSnapshot, left: SnapshotLeft = {}): SnapshotHeadline {
  const { grossUsd, netUsd } = snapshot.totals, complete = snapshot.totals.complete && !walletsLeft(left).length;
  if (netUsd !== null) return { kind: 'NET', usd: netUsd, complete, why: null };
  return { kind: grossUsd === null ? 'NONE' : 'ASSETS', usd: grossUsd, complete: false, why: netWithheld(snapshot) };
}

export type SnapshotPart = { readonly usd: string | null; readonly complete: boolean };
/**
 * The three parts of the headline, each with its own state: a part is partial when something it covers was not read, has no price, or belongs to a wallet that is not here.
 * A null amount is unknown, never zero.
 */
export function snapshotParts(snapshot: PortfolioSnapshot, left: SnapshotLeft = {}): { readonly wallet: SnapshotPart; readonly defi: SnapshotPart; readonly debt: SnapshotPart } {
  const { networks, protocols } = snapshot.coverage, whole = !walletsLeft(left).length, { walletUsd, defiUsd, debtUsd } = snapshot.totals;
  const unpriced = (part: 'WALLET' | 'DEFI' | 'DEBT') => snapshot.rows.some(row => countedAs(row) === part && row.valueUsd === null);
  const read = networks.every(network => network.status === 'NOT_ENABLED' || network.status === 'COMPLETE' && !discoveryGap(network));
  return { wallet: { usd: walletUsd, complete: whole && read && !unpriced('WALLET') && !snapshot.rows.some(row => row.kind === 'RECEIPT' && !markedRow(row)) },
    defi: { usd: defiUsd, complete: whole && protocols.every(protocolRead) && !unpriced('DEFI') }, debt: { usd: debtUsd, complete: whole && debtSearched(protocols) && !unpriced('DEBT') } };
}
/**
 * BUILD-FLOFI-UFA-002: what can be used of what is in the wallets, with why it is not whole and the value of what is held back. With `held` it adds up to the wallets' part. An estimate: the network fee and
 * the last word on any operation are its simulation's.
 */
export function availablePart(snapshot: PortfolioSnapshot, left: SnapshotLeft = {}): SnapshotPart & { readonly why: readonly Said[]; /** The part of `why` that no other gap of the snapshot says. */ readonly unsure: readonly Said[]; readonly held: readonly { readonly label: string; readonly usd: string }[]; readonly overview: BalanceOverview } {
  const overview = balanceOverview(snapshot), missing = walletsLeft(left), { gaps, sources } = overview, unproven = [...new Set(sources.filter(source => source.gap === 'WALLET_NOT_PROVEN').map(source => walletName(snapshot.wallets[source.wallet]!)))];
  const own = sources.filter(source => source.gap === 'OWN_RULES' || source.gap === 'BALANCE_NOT_READ').map(source => `${source.asset.symbol} · ${networkName(source.network)}`);
  const unsure = [...gaps.includes('OPERATION_UNSETTLED') ? [said(SNAPSHOT_TEXT.unsettled)] : [], ...gaps.includes('HOLDS_NOT_READ') ? [said(SNAPSHOT_TEXT.holdsUnread)] : [], ...unproven.length ? [said(SNAPSHOT_TEXT.holdsUnverified, list(unproven))] : [],
    ...own.length ? [said(SNAPSHOT_TEXT.ownRules, list(own))] : [], ...gaps.includes('BITCOIN_NOT_READ') ? [said(SNAPSHOT_TEXT.bitcoinSpendable)] : []];
  const why = [...missing, ...gaps.includes('NETWORK_NOT_READ') ? snapshotGaps(snapshot).filter(gap => gap.text === SNAPSHOT_TEXT.networks || gap.text === SNAPSHOT_TEXT.networksPartly) : [], ...unsure, ...gaps.includes('NO_PRICE') ? [said(SNAPSHOT_TEXT.availableUnpriced)] : []];
  return { usd: overview.availableUsd, complete: overview.complete && !missing.length, why, unsure, held: HELD_PARTS.flatMap(part => signedCents(overview.heldUsd[part])! > 0n ? [{ label: HELD_LABEL[part], usd: overview.heldUsd[part] }] : []), overview };
}
/** Everything the totals miss because it was not read, in words. Empty when all of it was. */
export function snapshotGaps(snapshot: PortfolioSnapshot): readonly Said[] {
  const { networks, protocols } = snapshot.coverage;
  const of = <T extends { readonly wallet: number }>(text: string, items: readonly T[], all: readonly T[], label: (item: T) => string) => items.length ? [said(text, concerned(snapshot, items, all, label).join(', '))] : [];
  const receipts = snapshot.rows.filter(row => row.kind === 'RECEIPT' && !markedRow(row));
  return [
    ...of(SNAPSHOT_TEXT.networks, networks.filter(network => network.status === 'UNAVAILABLE'), networks, networkOf),
    ...of(SNAPSHOT_TEXT.networksPartly, networks.filter(network => network.status === 'PARTIAL'), networks, networkOf),
    ...of(SNAPSHOT_TEXT.tokensPartly, networks.filter(discoveryGap), networks, networkOf),
    ...of(SNAPSHOT_TEXT.protocols, protocols.filter(protocol => protocol.status === 'UNAVAILABLE'), protocols, placeOf),
    ...of(SNAPSHOT_TEXT.protocolsPartly, protocols.filter(protocol => protocol.status === 'PARTIAL'), protocols, placeOf),
    ...of(SNAPSHOT_TEXT.protocolsOff, protocols.filter(protocol => protocol.notServed), protocols, placeOf),
    ...protocols.some(protocol => protocol.status === 'WALLET_UNVERIFIED')
      ? [said(SNAPSHOT_TEXT.unverified, list(protocols.flatMap(protocol => protocol.status === 'WALLET_UNVERIFIED' ? [walletName(snapshot.wallets[protocol.wallet]!)] : [])))] : [],
    ...receipts.length ? [said(SNAPSHOT_TEXT.receipts, list(receipts.map(row => `${row.asset.symbol} · ${networkName(row.network)}`)))] : [],
  ];
}
/** The networks this deployment does not read at all: a person with funds there would miss them. */
export function networksOff(snapshot: PortfolioSnapshot): readonly Said[] {
  const off = snapshot.coverage.networks.filter(network => network.status === 'NOT_ENABLED');
  return off.length ? [said(SNAPSHOT_TEXT.networksOff, list(off.map(network => networkName(network.network))))] : [];
}
/** What this deployment never looked for: a limit of the figures, not a failure of this reading. */
export function snapshotLimits(snapshot: PortfolioSnapshot): readonly Said[] {
  const { networks } = snapshot.coverage;
  const listOnly = networks.filter(network => network.network !== 'bitcoin' && network.status !== 'NOT_ENABLED' && network.status !== 'UNAVAILABLE' && (network.discovery === 'NOT_CONFIGURED' || network.discovery === 'UNSUPPORTED'));
  return [...networksOff(snapshot),
    ...listOnly.length ? [said(SNAPSHOT_TEXT.tokensOff, list(listOnly.map(network => networkName(network.network))))] : []];
}

export type WalletFigures = { readonly index: number; readonly wallet: SnapshotWallet; /** What it holds, before its own debts; null when nothing of it is known. */ readonly assetsUsd: string | null;
  /** Null when it owes nothing that was read. */ readonly debtUsd: string | null; /** False when it may owe more than `debtUsd`: a debt has no price, or not everywhere was looked. */ readonly debtComplete: boolean;
  readonly complete: boolean };
/** Every wallet of the snapshot with its own total, in the snapshot's order. The assets add up to `totals.grossUsd`. */
export function walletFigures(snapshot: PortfolioSnapshot): readonly WalletFigures[] {
  return snapshot.wallets.map((wallet, index) => {
    const rows = snapshot.rows.filter(row => row.wallet === index), networks = snapshot.coverage.networks.filter(network => network.wallet === index && network.status !== 'NOT_ENABLED');
    const sum = (kinds: readonly (string | null)[]) => rows.reduce((total, row) => kinds.includes(countedAs(row)) ? total + (signedCents(row.valueUsd) ?? 0n) : total, 0n);
    const assets = sum(['WALLET', 'DEFI']), debt = sum(['DEBT']);
    const protocols = snapshot.coverage.protocols.filter(protocol => protocol.wallet === index), debtComplete = debtSearched(protocols) && !rows.some(row => row.kind === 'DEBT' && row.valueUsd === null);
    const complete = networks.length > 0 && networks.every(network => network.status === 'COMPLETE' && !discoveryGap(network)) && protocols.every(protocolRead)
      && !rows.some(row => countedAs(row) !== null && row.valueUsd === null || row.kind === 'RECEIPT' && !markedRow(row));
    return { index, wallet, assetsUsd: assets > 0n || complete ? centsText(assets) : null, debtUsd: debt > 0n ? centsText(debt) : null, debtComplete, complete };
  });
}

export type SnapshotGroups = {
  /** What a table of the wallets' assets draws: the listed ones, and every other balance a total counts. Its values add up to `totals.walletUsd`. Being here makes no token executable. */ readonly assets: readonly SnapshotRow[];
  /** Balances of assets FloFi's own list names. */ readonly listed: readonly SnapshotRow[];
  /** Tokens outside it: read on chain, never vouched for, never executable by being here. */ readonly unverified: readonly SnapshotRow[];
  /** Suspected spam and tokens with too little market: listed, never counted. */ readonly marked: readonly SnapshotRow[];
  /** Fees and rewards a position would pay now: apart from every total. One that was read as nothing is a fact of its position (`SnapshotRow`), and nothing to collect. */ readonly collectable: readonly SnapshotRow[];
  /** Rows that should count and have no value, whatever they are part of. */ readonly unpriced: readonly SnapshotRow[] };
/** The rows by how a surface must show them, largest value first. A position's own rows are the position cards' to draw. */
export function snapshotGroups(snapshot: PortfolioSnapshot): SnapshotGroups {
  const rows = [...snapshot.rows].sort(byValue), wallet = (row: SnapshotRow) => row.kind === 'LIQUID' || row.kind === 'RECEIPT';
  return { assets: rows.filter(row => wallet(row) && !markedRow(row) && (row.catalog || countedAs(row) === 'WALLET' && (signedCents(row.valueUsd) ?? 0n) > 0n)), listed: rows.filter(row => wallet(row) && row.catalog && !markedRow(row)), unverified: rows.filter(row => wallet(row) && !row.catalog && !markedRow(row)), marked: rows.filter(markedRow),
    collectable: rows.filter(row => (row.kind === 'COLLECTABLE_FEE' || row.kind === 'REWARD') && !markedRow(row) && !(row.units !== null && /^0+$/.test(row.units))), unpriced: rows.filter(row => countedAs(row) !== null && row.valueUsd === null) };
}
/** A pool position that says nothing of its fees, and an amount that is only the least there is. */
const feesUnstated = ({ rows }: PortfolioSnapshot, row: SnapshotRow): boolean => row.kind === 'LIQUIDITY' && !rows.some(other => other.kind === 'COLLECTABLE_FEE' && other.wallet === row.wallet && other.positionId === row.positionId);
export const leastKnown = (row: SnapshotRow): boolean => (row.kind === 'COLLECTABLE_FEE' || row.kind === 'REWARD') && row.recorded === true && !markedRow(row);
/**
 * What can be collected in all, and whether that is all of it: a protocol that was not read whole, a wallet left out, a row without a value, one that states only what was recorded so far (nothing too), a pool
 * position that says nothing of its fees, or a position whose rewards could not be read leaves more to know.
 */
export function collectablePart(snapshot: PortfolioSnapshot, left: SnapshotLeft = {}): SnapshotPart {
  const { collectable } = snapshotGroups(snapshot), sum = rowsPart(collectable);
  const more = snapshot.rows.some(row => feesUnstated(snapshot, row) || leastKnown(row));
  return { usd: sum.usd, complete: sum.complete && !more && !unreadRewards(snapshot).length && !walletsLeft(left).length && snapshot.coverage.protocols.every(protocolRead) };
}
/** Why the sum of what can be collected is not whole, in words: whatever makes `collectablePart` partial, except a row that says its own reason. */
export function collectableGaps(snapshot: PortfolioSnapshot): readonly Said[] {
  const { protocols } = snapshot.coverage, more = [...new Set(snapshot.rows.filter(row => feesUnstated(snapshot, row) || leastKnown(row)).map(row => `${row.protocol} · ${networkName(row.network)}`))];
  return [...rewardsUnreadText(snapshot), ...more.length ? [said(SNAPSHOT_TEXT.collectableMore, list(more))] : [], ...snapshotGaps({ ...snapshot, rows: [], coverage: { ...snapshot.coverage, networks: [], protocols } })];
}
export const unreadRewards = (snapshot: PortfolioSnapshot) => (snapshot.rewards ?? []).filter(item => item.code !== null);
/** The positions whose rewards could not be read, in words. */
export function rewardsUnreadText(snapshot: PortfolioSnapshot): readonly Said[] {
  const unread = unreadRewards(snapshot);
  return unread.length ? [said(SNAPSHOT_TEXT.rewardsUnread, concerned<Pick<SnapshotProtocolCoverage, 'wallet' | 'protocol' | 'network'>>(snapshot, unread, snapshot.coverage.protocols, placeOf).join(', '))] : [];
}
/** The exact sum of the values stated in `rows`, or null when none has one. */
export function rowsTotal(rows: readonly SnapshotRow[]): string | null {
  const cents = rows.flatMap(row => signedCents(row.valueUsd) ?? []);
  return cents.length ? centsText(cents.reduce((a, b) => a + b, 0n)) : null;
}
/** The same sum with its state: a row without a value makes it partial, and it must be said beside the figure. */
export const rowsPart = (rows: readonly SnapshotRow[]): SnapshotPart => ({ usd: rowsTotal(rows), complete: rows.every(row => row.valueUsd !== null) });
const percent = (bps: number, language: PortfolioLanguage) => `${new Intl.NumberFormat(language === 'PT' ? 'pt-BR' : 'en', { maximumFractionDigits: 2 }).format(bps / 100)}%`;
/** A lending position's risk in its protocol's own terms: Aave's health factor, or the loan to value and the point where liquidation starts. Null when neither was read. */
export function riskText(risk: SnapshotRisk, language: PortfolioLanguage): readonly Said[] | null {
  if (risk.healthFactor !== null) return [said(SNAPSHOT_TEXT.health, language === 'PT' ? risk.healthFactor.replace('.', ',') : risk.healthFactor)];
  if (risk.ltvBps === null) return null;
  return risk.liquidationLtvBps === null ? [said(SNAPSHOT_TEXT.ltvAlone, percent(risk.ltvBps, language)), said(SNAPSHOT_TEXT.noLimit)]
    : [said(SNAPSHOT_TEXT.ltv, percent(risk.ltvBps, language), percent(risk.liquidationLtvBps, language))];
}
/** Whether the protocol itself would already liquidate. Nothing earlier is called a danger here: FloFi states the figures and their limit. */
export const liquidatable = (risk: SnapshotRisk): boolean => risk.healthFactor !== null ? /^0(?:\.|$)/.test(risk.healthFactor)
  : risk.ltvBps !== null && risk.liquidationLtvBps !== null && risk.ltvBps >= risk.liquidationLtvBps;
