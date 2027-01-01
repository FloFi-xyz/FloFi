// SPDX-License-Identifier: AGPL-3.0-only
import type { LiquidityPositionView } from './liquidity-positions.ts';
import type { LendingPositionView } from './solana-lending-positions.ts';
import type { PositionRange } from './pool-range.ts';

import type { PortfolioSnapshotResult, SnapshotWallet } from './portfolio-snapshot.ts';
import type { WalletPortfolio } from './wallet-portfolio.ts';

/** The read-only portfolio port (the gateway injects the deployment's; tests inject a double). */
export type PortfolioReadPort = {
  readonly balances: (wallet: PositionWallet) => Promise<WalletPortfolio>;
  readonly positions?: (wallet: PositionWallet) => Promise<readonly PositionScan[]>;
  /**
   * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (A): the canonical snapshot of wallets the CALLER already authorized (it never resolves or adds one), with balances,
   * tokens, DeFi positions, debts and totals under the one valuation policy `balances` follows too.
   */
  readonly snapshot?: (wallets: readonly SnapshotWallet[]) => Promise<PortfolioSnapshotResult>;
};

export type PositionWallet = { readonly namespace: 'eip155' | 'solana'; readonly address: string };
/** BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: 'Kamino Lend' and 'Jupiter Lend' are Solana lending scans (one per protocol, each position's own view). */
export type PositionProtocol = 'Aave V3' | 'Uniswap V3' | 'Orca Whirlpools' | 'Meteora DLMM' | 'Raydium CLMM' | 'Kamino Lend' | 'Jupiter Lend';
export type PositionValuation = { readonly usd: string; readonly observedAt: string; readonly expiresAt: string };
export type PositionAsset = {
  readonly address: string;
  readonly symbol: string;
  readonly decimals: number;
  /** Null means the amount could not be read or derived for this position. */
  readonly units: string | null;
  /** Fees/owed tokens checkpointed on chain, distinct from principal and from newly accrued fees. */
  readonly recordedOwedUnits?: string;
  /**
   * The protocol's own oracle price of one whole token, in USD (Aave's AaveOracle, Kamino's reserve price), as a plain decimal. The portfolio snapshot
   * uses it only when neither a verified feed nor CoinGecko can price the asset; it is never a Chainlink valuation. Absent when the protocol gave none.
   */
  readonly oraclePriceUsd?: string;
  readonly valuation: PositionValuation | null;
};
/** One token a protocol's own program owes a position beside its principal, its interest and its fees. */
export type PositionReward = { readonly address: string; readonly symbol: string; readonly decimals: number; /** Base units a claim would pay now. */ readonly units: string;
  /** More has accrued than could be worked out: `units` is the least it is owed. */ readonly recorded?: true; /** Owed, and the protocol does not let it be claimed yet. */ readonly waiting?: true };
/**
 * BUILD-FLOFI-AUTOMATION-SOLANA-DEFI-002 (P02). READ: every reward of the programs FloFi asked about this position (its own reserves or pool, and on Kamino the reserves FloFi registers), zero included. UNREAD: it could not be read (a closed code), which is never zero.
 * IN_DEPOSIT: the protocol pays them into the deposit itself, so they are in its balance and there is nothing to claim. Absent: FloFi reads none for this protocol. Campaigns and points somebody
 * pays outside the protocol's program are in no state here, and none is claimed to exist.
 */
export type PositionRewards = { readonly state: 'READ'; readonly items: readonly PositionReward[]; readonly observedAt: string } | { readonly state: 'UNREAD'; readonly code: string } | { readonly state: 'IN_DEPOSIT' };
export type DefiPosition = {
  readonly id: string;
  readonly type: 'SUPPLIED' | 'VARIABLE_DEBT' | 'LIQUIDITY';
  readonly assets: readonly PositionAsset[];
  readonly collateralEnabled?: boolean | null;
  /** BUILD-FLOFI-UFA-008: FloFi shows it and its steps are refused for the whole account (Aave V3 in E-mode). A Solana one says so in `lending`. */ readonly readOnly?: true;
  /**
   * An Aave row's current variable rate as APY in PERCENT ("4.1234"): the supply rate of a SUPPLIED row, the borrow rate of a VARIABLE_DEBT row; null when it
   * was not read. Informational and variable, never a promise. A Solana lending row's rates stay in `lending` (base APR per asset, rewards apart).
   */
  readonly apyPercent?: string | null;
  /** BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: a concentrated-liquidity position's verified identity, range, owed and collectable amounts and the operations FloFi can prepare. */
  readonly liquidity?: LiquidityPositionView;
  /**
   * BUILD-FLOFI-POSITION-GUARDIAN-001: the pool of a LIQUIDITY row, read with the position: its price range as a person reads it, and what the pool holds of its two tokens
   * (base units, uncollected fees included; null when it was not read).
   */
  readonly pool?: { readonly range: PositionRange; readonly reserves: readonly [string, string] | null;
    /** BUILD-FLOFI-AUTOMATION-COMPLETE-001 (P05): the part of a swap's fee that goes to the pool's liquidity, in basis points of it, read with the pool. Absent: not read, or the pool changes its fee by itself. */ readonly lpFeeBps?: number };
  /**
   * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a Kamino Lend obligation, Jupiter Lend Borrow vault position or Jupiter Lend Earn deposit this row belongs
   * to (its SUPPLIED and VARIABLE_DEBT rows carry the same view): protocol-native risk, rates, freshness and identifiers. Never an Aave health factor.
   */
  readonly lending?: LendingPositionView;
  /** Said once a position: on the first of a lending position's two rows. */ readonly rewards?: PositionRewards;
  /** A liquidity position whose liquidity was locked for good: it pays its owner fees and rewards, and is no part of what they hold. */ readonly locked?: true;
};
/** A coverage limit or a read failure of one scan (closed code; `position` names the position it concerns, when one). */
export type PositionScanNotice = { readonly code: string; readonly position: string | null };

export type PositionScan = {
  readonly protocol: PositionProtocol;
  readonly network: string;
  readonly chain: string;
  readonly status: 'COMPLETE' | 'PARTIAL' | 'UNAVAILABLE' | 'UNSUPPORTED' | 'NETWORK_UNAVAILABLE';
  readonly observedAt: string | null;
  readonly provenance: 'PUBLIC_MAINNET' | 'MOCKED' | null;
  readonly positions: readonly DefiPosition[];
  readonly risk?: { readonly healthFactor: string; readonly liquidationThresholdBps: string;
    /** Debt over collateral at the protocol's own prices, in basis points (rounded up; absent when it was not read). */ readonly ltvBps?: number };
  /** BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001 (lending scans only): what this scan could not cover or read, never silence. */
  readonly notices?: readonly PositionScanNotice[];
  /**
   * BUILD-FLOFI-POSITION-GUARDIAN-001: positions the protocol says it liquidated, by the key each had before (`lendingPositionKey`). They are not in `positions`, because what
   * is left of them cannot be stated, and each has its notice too. Absent: none.
   */
  readonly liquidated?: readonly string[];
  /** Pool scans, with PARTIAL only: every certificate the wallet has was found and read, so what is missing is only an amount or a pool. A position that is not in `positions` is not there. */ readonly accounted?: true;
  /** Pool scans, with PARTIAL only: the same, except that the wallet also has positions in pools this scan never lists. One it did list before and does not now is gone. */ readonly otherPools?: true;
  /** Kamino Lend only: the ordinary accounts a deposit or a repayment that names none would meet, the empty ones too (`kamino-account.ts`). */ readonly kamino?: import('./kamino-account.ts').KaminoAccounts;
};
export const positionsWalletKey = (wallet: PositionWallet) => `${wallet.namespace}:${wallet.address}`;
