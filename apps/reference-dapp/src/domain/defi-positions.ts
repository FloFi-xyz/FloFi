// SPDX-License-Identifier: AGPL-3.0-only
import type { LiquidityPositionView } from './liquidity-positions';
import type { LendingPositionView } from './solana-lending-positions';

import type { WalletPortfolio } from './wallet-portfolio';

/** The read-only portfolio port (the gateway injects the deployment's; tests inject a double). */
export type PortfolioReadPort = {
  readonly balances: (wallet: PositionWallet) => Promise<WalletPortfolio>;
  readonly positions?: (wallet: PositionWallet) => Promise<readonly PositionScan[]>;
};

export type PositionWallet = { readonly namespace: 'eip155' | 'solana'; readonly address: string };
/** BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: 'Kamino Lend' and 'Jupiter Lend' are Solana lending scans (one per protocol, each position's own view). */
export type PositionProtocol = 'Aave V3' | 'Uniswap V3' | 'Orca Whirlpools' | 'Kamino Lend' | 'Jupiter Lend';
export type PositionValuation = { readonly usd: string; readonly observedAt: string; readonly expiresAt: string };
export type PositionAsset = {
  readonly address: string;
  readonly symbol: string;
  readonly decimals: number;
  /** Null means the amount could not be read or derived for this position. */
  readonly units: string | null;
  /** Fees/owed tokens checkpointed on chain, distinct from principal and from newly accrued fees. */
  readonly recordedOwedUnits?: string;
  readonly valuation: PositionValuation | null;
};
export type DefiPosition = {
  readonly id: string;
  readonly type: 'SUPPLIED' | 'VARIABLE_DEBT' | 'LIQUIDITY';
  readonly assets: readonly PositionAsset[];
  readonly collateralEnabled?: boolean | null;
  /** BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: a concentrated-liquidity position's verified identity, range, owed and collectable amounts and the operations FloFi can prepare. */
  readonly liquidity?: LiquidityPositionView;
  /**
   * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a Kamino Lend obligation, Jupiter Lend Borrow vault position or Jupiter Lend Earn deposit this row belongs
   * to (its SUPPLIED and VARIABLE_DEBT rows carry the same view): protocol-native risk, rates, freshness and identifiers. Never an Aave health factor.
   */
  readonly lending?: LendingPositionView;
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
  readonly risk?: { readonly healthFactor: string; readonly liquidationThresholdBps: string };
  /** BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001 (lending scans only): what this scan could not cover or read, never silence. */
  readonly notices?: readonly PositionScanNotice[];
};
export const positionsWalletKey = (wallet: PositionWallet) => `${wallet.namespace}:${wallet.address}`;
