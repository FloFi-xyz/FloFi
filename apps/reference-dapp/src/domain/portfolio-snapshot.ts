// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (A02, A03): the one portfolio contract Web chat, Dashboard, Telegram and MCP read. It is composed on the server from
 * the existing balance and position readers (`server/portfolio-service.ts`) for wallets the CALLER already authorized; nothing here resolves a wallet.
 *
 *   grossUsd = walletUsd + defiUsd      netUsd = grossUsd − debtUsd
 *
 * Every amount is an exact decimal string at cents. A balance that could not be read and a price that is missing are never zero: the row stays, with its
 * reason, and the totals say they are partial. `netUsd` is null while a debt is unpriced or a lending scan failed, because it would overstate the person's
 * money. Figures of this contract never reach an AI model.
 */
export type SnapshotWallet = { readonly namespace: 'eip155' | 'solana' | 'bip122'; readonly address: string;
  /** Whether the caller proved the wallet (or linked it to the account): positions are read only for such wallets. */ readonly verified: boolean;
  /** Connected in this browser, or linked to the account and not connected here. */ readonly origin: 'CONNECTED' | 'ACCOUNT' };
/** LIQUID: a wallet balance. RECEIPT: a wallet token that represents a position another row may already hold: listed, never added to a total. */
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
  readonly price: { readonly usd: string; readonly source: SnapshotPriceSource; readonly observedAt: string } | null;
  readonly valueUsd: string | null;
  readonly unpriced: SnapshotUnpriced | null;
  readonly discovery: SnapshotDiscovery;
  /** Whether FloFi's execution catalog holds this exact asset. Discovery never makes an asset executable. */ readonly catalog: boolean;
  /** Percent APY of a lending row, as read from the protocol; null when it was not read. */ readonly apyPercent: string | null;
};
export type SnapshotNetworkCoverage = { readonly wallet: number; readonly network: string;
  readonly status: 'COMPLETE' | 'PARTIAL' | 'UNAVAILABLE' | 'NOT_ENABLED';
  /** Tokens outside the catalog: COMPLETE, PARTIAL, or why they were not looked for. */ readonly discovery: 'COMPLETE' | 'PARTIAL' | 'NOT_CONFIGURED' | 'UNSUPPORTED' | 'UNAVAILABLE';
  readonly observedAt: string | null; readonly code: string | null };
export type SnapshotProtocolCoverage = { readonly wallet: number; readonly network: string; readonly protocol: string;
  readonly status: 'COMPLETE' | 'PARTIAL' | 'UNAVAILABLE' | 'UNSUPPORTED' | 'WALLET_UNVERIFIED'; readonly observedAt: string | null };
export type SnapshotRisk = { readonly wallet: number; readonly network: string; readonly protocol: string; readonly positionId: string | null;
  /** Aave only. Never derived for another protocol. */ readonly healthFactor: string | null;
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
    readonly unpricedCount: number; readonly suspectedSpamCount: number;
    /** Always stated: Cloak balances live only in the person's unlocked browser and are never part of a server snapshot. */ readonly privateBalances: 'NOT_INCLUDED' };
  readonly mocked: boolean;
};
export type PortfolioSnapshotResult = { readonly ok: true; readonly snapshot: PortfolioSnapshot } | { readonly ok: false; readonly code: string };
