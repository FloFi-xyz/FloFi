// SPDX-License-Identifier: AGPL-3.0-only
import { AAVE_V3_LENDING_PROFILES } from '@defi-workflow-engine/action-registry';
import type { SupplyRecord } from '../server/supply-service.ts';

/** Presentation only. Wallet movement and the interest-bearing position are separate observations. */
export function aaveReceipt(record: SupplyRecord, hash: string) {
  const { chain, asset } = record.review;
  if (typeof asset !== 'string') return null;
  const reserve = AAVE_V3_LENDING_PROFILES.find(p => p.chain === chain && p.asset === asset.toLowerCase());
  const observed = record.observations?.findLast(o => o.receipt?.transactionHash === hash);
  if (!reserve || !hash || observed?.verdict !== 'RECONCILED') return null;
  const { prePosition: pre, postPosition: post, delta } = observed;
  const change = pre && post && /^\d+$/.test(pre.balance) && /^\d+$/.test(post.balance) ? BigInt(post.balance) - BigInt(pre.balance) : null;
  // Supply and Transfer logs bind this exact amount. A whole-block wallet delta can also include unrelated credits.
  const actual = observed.reason === 'SUPPLY_TRANSACTION_AND_POSITION_VERIFIED' ? record.review.amount
    : change === null ? null : String(change < 0n ? -change : change);
  return { symbol: reserve.symbol, decimals: reserve.decimals, position: delta, actual };
}

export type AaveReceipt = NonNullable<ReturnType<typeof aaveReceipt>>;

export function visibleSupply(step: { owner?: string; supplyReceipt?: AaveReceipt } | undefined, account: string | null) {
  return account && step?.owner && step.owner.toLowerCase() === account.toLowerCase() ? step.supplyReceipt : undefined;
}

/** Reuse the status read that proved this sequence step. Never read amounts from the browser pointer. */
export function restoredSupply(value: unknown, runKey: string, chain: string, asset: string | null) {
  const record = value as SupplyRecord | null;
  if (record?.format !== 'gryloo.supply-run.v1' || record.id !== runKey || record.verdict !== 'RECONCILED'
    || record.review?.chain !== chain || typeof asset !== 'string' || typeof record.review.asset !== 'string' || record.review.asset.toLowerCase() !== asset.toLowerCase()
    || !Array.isArray(record.attempts) || !Array.isArray(record.observations)) return null;
  const hash = record.attempts.find(a => a.step === 'SUPPLY' && a.reconciled && a.state === 'CONFIRMED')?.transactionHash;
  return hash ? aaveReceipt(record, hash) : null;
}
