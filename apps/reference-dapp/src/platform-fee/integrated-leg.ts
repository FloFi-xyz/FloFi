// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001 (WS01): the pure, dependency-free part of integrated fee collection — the plan's shape, the reviewed leg
 * and the verified collection read from a durable record, and the pre-signature re-check. Loadable by plain Node (the API's flow coordinators import
 * it at startup); the planner itself (`integrated.ts`) needs the canonical policy modules and is loaded lazily.
 */
import type { FeeLine } from './principal.ts';

export const SOLANA_MAINNET_CHAIN = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp';
/** Networks where a treasury of each namespace may be credited (mainnets only: test networks are never collected). */
export const INTEGRATED_FEE_NETWORKS: Readonly<Record<string, 'eip155' | 'solana'>> = Object.freeze({
  'eip155:1': 'eip155', 'eip155:8453': 'eip155', 'eip155:42161': 'eip155', 'eip155:4663': 'eip155', [SOLANA_MAINNET_CHAIN]: 'solana',
});

export type IntegratedFeePlan =
  | { readonly kind: 'COLLECT'; readonly policyId: string; readonly namespace: 'eip155' | 'solana'; readonly treasury: string; readonly line: FeeLine;
      readonly treatment: 'DEDUCTED' | 'ON_TOP'; readonly gross: string; readonly net: string; readonly debit: string }
  | { readonly kind: 'NOT_COLLECTED'; readonly code: string; readonly line: FeeLine | null }
  | { readonly kind: 'INACTIVE'; readonly code: string }
  | { readonly kind: 'NONE'; readonly code: string };

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
/**
 * The reviewed in-transaction leg of a durable single-flow record, or null. Solana flows bind it in their Review (`review.platformFee`); an EVM swap
 * binds it in its quote's manifest (`quote.platformFee`).
 */
export type ReviewedFeeLeg = { readonly policyId: string; readonly treasury: string; readonly amount: string };
export function reviewedFeeLeg(record: unknown): ReviewedFeeLeg | null {
  const holder = object(record) ? object(record.review) ? record.review : object(record.quote) ? record.quote : null : null;
  const leg = holder && object(holder.platformFee) ? holder.platformFee : null;
  return leg && typeof leg.policyId === 'string' && typeof leg.treasury === 'string' && typeof leg.amount === 'string' && /^[1-9][0-9]{0,77}$/.test(leg.amount)
    ? { policyId: leg.policyId, treasury: leg.treasury, amount: leg.amount } : null;
}
/** The same treasury: exact for Solana (base58 is case-sensitive), case-insensitive for an EVM address (checksummed vs lower-case). */
export const sameTreasury = (a: string, b: string): boolean => a.startsWith('0x') && b.startsWith('0x') ? a.toLowerCase() === b.toLowerCase() : a === b;
/**
 * The verified collection of a reconciled record, or null: the leg proven by the record's own reconciliation for exactly the reviewed leg —
 * a Solana run's LAST reconciled observation (`observations[-1].platformFee`), or an EVM swap's reconciled outcome (`outcome.platformFee`).
 */
export type CollectedFee = { readonly treasury: string; readonly amount: string; readonly transaction: string };
export function collectedFeeOf(record: unknown): CollectedFee | null {
  if (!object(record)) return null;
  const leg = reviewedFeeLeg(record);
  if (!leg) return null;
  let fee: Record<string, unknown> | null = null;
  if (record.verdict === 'RECONCILED' && Array.isArray(record.observations)) {
    const last = record.observations.at(-1);
    fee = object(last) && last.verdict === 'RECONCILED' && object(last.platformFee) ? last.platformFee : null;
  } else if (object(record.outcome) && !record.divergence) fee = object(record.outcome.platformFee) ? record.outcome.platformFee : null;
  if (!fee || fee.verified !== true || typeof fee.treasury !== 'string' || !sameTreasury(fee.treasury, leg.treasury) || fee.amount !== leg.amount || fee.policyId !== leg.policyId) return null;
  const transaction = typeof fee.signature === 'string' ? fee.signature : typeof fee.transactionHash === 'string' ? fee.transactionHash : null;
  return transaction ? { treasury: leg.treasury, amount: leg.amount, transaction } : null;
}

/**
 * Whether a Review's leg is still exactly what the server would compose now (checked right before the wallet is asked): the same policy, the same
 * configured treasury and the same amount. False after the kill switch, a treasury change or a policy change: a fresh Simulate is required.
 */
export function legStillAuthorized(leg: ReviewedFeeLeg, plan: IntegratedFeePlan): boolean {
  return plan.kind === 'COLLECT' && plan.policyId === leg.policyId && sameTreasury(plan.treasury, leg.treasury) && plan.line.fee === leg.amount;
}

/** The fee an automatic swap's own mined transaction proved, as its settled step recorded it (`delegation/automation-wallet-driver.ts`). */
export type AutomaticFee = { readonly chain: string; readonly address: string; readonly decimals: number; readonly amount: string; readonly policyId: string; readonly treasury: string; readonly transactionHash: string };
export function automaticFeeOf(reconciliation: unknown): AutomaticFee | null {
  const fee = (reconciliation as { evidence?: { platformFee?: Partial<AutomaticFee> & { verified?: unknown } } } | null)?.evidence?.platformFee;
  return fee?.verified === true && [fee.chain, fee.address, fee.policyId, fee.treasury].every(v => typeof v === 'string') && Number.isInteger(fee.decimals) && typeof fee.amount === 'string' && /^[1-9][0-9]{0,77}$/.test(fee.amount) && /^0x[0-9a-f]{64}$/.test(fee.transactionHash ?? '')
    ? fee as AutomaticFee : null;
}
