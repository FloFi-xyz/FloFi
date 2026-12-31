// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-WORKFLOW-FAST-CONTINUATION-001: when the step after a bridge may go on, before the bridge is reconciled.
 *
 * A bridge reconciles only once both of its networks made it final, which takes 8 to 14 minutes on Arbitrum. The next step needs less: the delivery itself,
 * verified on its own network by the bridge's own verifier. A credit is that fact, written on the bridge's durable record by the server's observation of the
 * chain and by nothing else. It never says that the bridge is reconciled, and the source network's finality is still required for that.
 *
 *   CONFIRMED   the block that holds the delivery has the depth FloFi asks of its own transactions on that network (`EvmNetworkProfile.confirmations`)
 *   POSTED      Arbitrum chains only: the batch that holds that block is on Ethereum, itself at Ethereum's depth
 *   FINAL       the network calls the block `safe` (EVM) or finalized (Solana)
 *   LOST        the network went back and the block is no longer in it: the credit allows nothing, and never does again. The bridge goes on to its own end
 *
 * POSTED and FINAL let the next step be signed. CONFIRMED does so only for a step that takes an exact amount of the delivered token, and more of it than the wallet holds
 * beside the delivery: without the delivery that transaction reverts, so funds the owner had before are never spent in its place. That is read again and again, and one that was
 * not read lately allows nothing. Everything else waits for POSTED or FINAL: a wallet that holds enough of the token already, the network's own coin (a transaction it cannot pay for is not refused, it stays pending), a step that takes up
 * to an amount (a repayment, a pool), and a step that only comes after the bridge. Pure: read by the page and by the server alike.
 */
export const CREDIT_LEVELS = ['CONFIRMED', 'POSTED', 'FINAL', 'LOST'] as const;
export type CreditLevel = (typeof CREDIT_LEVELS)[number];
export type DeliveryCredit = {
  readonly level: CreditLevel;
  /**
   * The most the recipient was seen holding of the token beside this delivery, in atomic units; null while it is not known (always, for the network's own coin). It never falls,
   * so spending the delivery later hides nothing.
   */ readonly others: string | null;
  /** When the chain last answered for all of it. */ readonly at: string;
};
/** What the wallet holds may change at any time, so a CONFIRMED credit counts only this long after the chain was read for it; while its bridge is observed it is read again within `CREDIT_REREAD_MS`. */
export const CREDIT_FRESH_MS = 120_000, CREDIT_REREAD_MS = 45_000;
const UNITS = /^(0|[1-9][0-9]{0,77})$/;
const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
/** A well-formed credit, or null: anything else allows nothing. */
export function creditOf(value: unknown): DeliveryCredit | null {
  return isObject(value) && (CREDIT_LEVELS as readonly unknown[]).includes(value.level) && (value.others === null || typeof value.others === 'string' && UNITS.test(value.others))
    && typeof value.at === 'string' && Number.isFinite(Date.parse(value.at)) ? { level: value.level as CreditLevel, others: value.others as string | null, at: value.at } : null;
}
/** Whether `after` can follow `before` on one record: neither the depth nor what the wallet held beside the delivery ever falls. */
export const creditFollows = (before: DeliveryCredit, after: DeliveryCredit | null): boolean => after !== null
  && CREDIT_LEVELS.indexOf(after.level) >= CREDIT_LEVELS.indexOf(before.level) && (before.others === null || after.others !== null && BigInt(after.others) >= BigInt(before.others));
/** Whether a step may be signed on this credit. `exact`: the exact amount of the delivered token the step takes (`exactSpend`); null for any other step. */
export function creditAllows(credit: DeliveryCredit | null, exact: string | null, now: Date): boolean {
  if (!credit || credit.level === 'LOST') return false;
  if (credit.level !== 'CONFIRMED') return true;
  return now.getTime() - Date.parse(credit.at) <= CREDIT_FRESH_MS && exact !== null && UNITS.test(exact) && credit.others !== null && BigInt(credit.others) < BigInt(exact);
}
/** What a workflow run keeps of a credit on the bridge's step: the credit, and what was delivered. Never among the step's reconciled amounts. */
export type StepCredit = DeliveryCredit & { readonly received: readonly { readonly asset: string; readonly amount: string; readonly orderProof?: string }[] };
/** The code of a bridge step that delivered and is not reconciled yet. */
export const STEP_DELIVERED = 'STEP_DELIVERED';
/** Actions whose transaction takes exactly the reviewed amount of one token, or reverts. A repayment and a pool take up to theirs. */
/** Where a swap may be signed for a relayer to send later (`ZEROX_GASLESS_CHAINS`): it could still run with other funds once the delivery is gone. */
export const RELAYED_SWAP_CHAINS: readonly string[] = ['eip155:4663'];
const EXACT_ACTIONS: readonly string[] = ['asset.transfer', 'transfer', 'asset.swap.exact-input', 'swap', 'supply', 'asset.bridge', 'bridge'];
/**
 * The exact amount a step takes of a delivered token, or null when it is not exact. `address`: the token, null for the network's own coin. `wrapped`: the network's wrapped
 * coin, which a bridge may unwrap first: the transaction that moves the funds then spends the coin and not the token.
 */
export const exactSpend = (step: { readonly action: string; readonly chain: string; readonly address: string | null; readonly amount: string }, wrapped: string | null): string | null =>
  EXACT_ACTIONS.includes(step.action) && step.address !== null && !(/swap/.test(step.action) && RELAYED_SWAP_CHAINS.includes(step.chain)) && !(step.action.endsWith('bridge') && step.address.toLowerCase() === wrapped?.toLowerCase()) ? step.amount : null;
/**
 * A bridge record that is not reconciled but holds a credit, written as the readers of a delivered amount will find it once it reconciles: they check the same
 * proof, recipient, asset and amount on it. Null for a record without a credit, or one that ended any other way. Only for reading what was delivered: the record
 * itself, its verdict and what is shown of it never change here.
 */
export function creditedRecord(record: unknown): { readonly record: Record<string, unknown>; readonly credit: DeliveryCredit } | null {
  if (!isObject(record) || record.verdict !== 'PENDING' || !isObject(record.source) || record.refund) return null;
  const credit = creditOf(record.credit), delivery = isObject(record.destination) ? record.destination : isObject(record.credit) && isObject(record.credit.delivery) ? record.credit.delivery : null;
  if (!credit || credit.level === 'LOST' || !delivery) return null;
  const router = record.format === 'flofi.router-run.v1', end = router ? { safe: true } : { final: true };
  if (!router && delivery.orderBound !== true) return null;
  return { credit, record: { ...record, verdict: 'RECONCILED', source: { ...record.source, ...end }, destination: { ...delivery, ...end }, ...router ? {} : { received: delivery.amount } } };
}
