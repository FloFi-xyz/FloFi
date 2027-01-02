// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-UNIVERSAL-ONRAMP-001: what the page knows of a purchase. Pure: no address of a provider, no internal position, no other person's anything. */
import type { RampFiat, RampMethod, RampRoute } from './providers.ts';
import type { RampSignal, RampState } from './operation.ts';

export type RampView = { readonly id: string; readonly provider: string; readonly providerName: string; readonly test: boolean; readonly state: RampState; readonly code: string | null;
  readonly fiat: string; /** A canonical decimal. */ readonly amount: string; readonly method: string; readonly route: RampRoute; readonly wallet: string;
  /** What the network shows in the wallet, in the asset's own units; null until it does. */ readonly received: string | null; readonly tx: string | null;
  /** The provider's reference, for its support and for reading its status again. */ readonly reference: string | null; readonly createdAt: string; readonly updatedAt: string };
export type RampProviderView = { readonly id: string; readonly name: string; readonly test: boolean; readonly fiat: readonly RampFiat[]; readonly methods: readonly RampMethod[]; readonly routes: readonly RampRoute[] };
/** `appId`: Privy's public identifier of this app, which its own browser code sends too. */
export type RampOverview = { readonly providers: readonly RampProviderView[]; readonly appId: string | null; /** The account's own addresses, where a purchase can go. */ readonly wallets: readonly { readonly ecosystem: 'evm' | 'solana'; readonly address: string; /** Its name in the account; empty for one that only signs in. */ readonly label: string }[]; readonly operations: readonly RampView[] };
export type RampRequest = { readonly provider: string; readonly fiat: string; readonly amount: string; readonly method: string; readonly route: string; readonly wallet: string };
export type RampReport = { readonly signal: RampSignal; /** The provider's own transaction id, when it gives one. */ readonly transaction: string | null };
