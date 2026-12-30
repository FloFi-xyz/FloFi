// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-AUTOMATION-SOLANA-003 (ADR-0014): what the Automations page is given. Amounts are exact decimals. No signed payment is ever in a view. */
import type { PaymentDates } from './calendar.ts';
import type { PaymentState, PlanState } from './pg-store.ts';

export type AssetView = { readonly symbol: string; readonly mint: string | null; readonly decimals: number };
export type PaymentInput = { readonly recipient: string; readonly mint: string | null; readonly amount: string; readonly dates: PaymentDates };
export type PaymentView = { readonly at: string; readonly until: string; readonly state: PaymentState; readonly code: string | null; readonly signature: string | null };
export type PlanView = { readonly planId: string; readonly version: number; readonly state: PlanState; readonly recipient: string; readonly asset: AssetView; readonly amount: string; readonly dates: PaymentDates; readonly payments: readonly PaymentView[];
  /** What this plan's deposits come to, in SOL. */ readonly deposit: string };
export type PreviewView = { readonly payments: readonly { readonly at: string; readonly until: string }[]; readonly asset: AssetView; readonly amount: string; readonly total: string; readonly recipient: string;
  /** In SOL: set aside until the plan ends; to open and close the plan; and for each payment. */ readonly deposit: string; readonly setupFee: string; readonly paymentFee: string;
  /** In SOL, for a token: what a payment also costs when the recipient has no account of it that day. It can happen more than once. */ readonly accountRent: string | null;
  /** The balance, of the token or of the SOL for its fees, does not cover all the payments today. It is not reserved: each one is made if the money is there on its day. */ readonly short: boolean };
export type OverviewView = { readonly canSchedule: boolean; readonly assets: readonly AssetView[]; readonly mostPayments: number; readonly plans: readonly PlanView[] };
/** What the wallet is asked for next. `PAY`: every payment of the plan, together. `NONE`: nothing is left to sign. */
export type WalletStepView = { readonly kind: 'OPEN' | 'PAY' | 'RETURN' | 'NONE'; readonly transactions: readonly string[]; readonly plan: PlanView };
/** `ready`: what was last sent is on the network and the next step can be asked for. */
export type StatusView = { readonly ready: boolean; readonly plan: PlanView };
/** FloFi Wallet's own screen says this for one transaction. `later`: it is not sent when that screen closes. */
export type SigningView = { readonly title: string; readonly action: string; readonly description: string; readonly later?: boolean };
