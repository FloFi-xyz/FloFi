// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-WORKFLOW-STATE-ISOLATION-001: what a valid simulation says on screen — what leaves the wallet, what is expected back and one network fee — from
 * the values the simulation or the whole-workflow Review already states. Presentation only: nothing here quotes, estimates or decides. An estimate is
 * never made of a ceiling: a runtime that only knows its maximum is said as "at most".
 */
import type { SimulationLine } from './simulation-presentation';
import { INCLUDED_NETWORK_FEE_LABEL } from './gas-payment';
import { feeAmountText, nativeFeeTotals } from './token-fee';
import { reviewBlockView, reviewStepItems, type ReviewBlockText, type ReviewStepItem } from './review-block';
import type { EditorExecutionReview } from '../editor/workflow-execution';

/** `ESTIMATED`: what the request is expected to cost ("≈"); `CEILING`: the most it can cost; `STATED`: said in words, or already taken out of the swap. */
export type NetworkFeeFact = { readonly kind: 'ESTIMATED' | 'CEILING' | 'STATED'; readonly text: ReviewBlockText };
const said = (key: string, parameters: readonly string[] = []): ReviewBlockText => ({ key, parameters, full: null });

/** The sum of plain amounts of one asset ("0.001 SOL"), exactly; null when they are not, so nothing is added that should not be. */
export function sumAmounts(values: readonly string[]): string | null {
  const parts = values.map(value => /^(\d+)(?:\.(\d+))? (\S+)$/.exec(value));
  if (!parts.length || parts.some(part => !part || part[3] !== parts[0]![3])) return null;
  if (parts.length === 1) return values[0]!;
  const scale = Math.max(...parts.map(part => part![2]?.length ?? 0));
  const digits = parts.reduce((sum, part) => sum + BigInt(part![1]! + (part![2] ?? '').padEnd(scale, '0')), 0n).toString().padStart(scale + 1, '0');
  const fraction = scale ? digits.slice(-scale).replace(/0+$/, '') : '';
  return `${scale ? digits.slice(0, -scale) : digits}${fraction ? `.${fraction}` : ''} ${parts[0]![3]}`;
}
/** The one network fee of a step's own simulation: its estimate, else its ceiling, else the fee 0x takes out of the swap. Null: not known yet. */
export function simulationNetworkFee(fees: readonly SimulationLine[]): NetworkFeeFact | null {
  const network = fees.filter(line => /\b(network|execution) (fee|cost)/i.test(line.label));
  const estimated = network.filter(line => line.treatment === 'ADDITIONAL'), total = sumAmounts(estimated.map(line => line.value));
  if (total) return { kind: 'ESTIMATED', text: said('{0}', [total]) };
  const ceilings = network.filter(line => line.treatment === 'CEILING'), ceiling = ceilings.find(line => /^Maximum network fee$/.test(line.label)) ?? ceilings[0];
  if (ceiling) return { kind: 'CEILING', text: said('{0}', [ceiling.value]) };
  const included = fees.find(line => line.label === INCLUDED_NETWORK_FEE_LABEL);
  return included ? { kind: 'STATED', text: said('{0} · taken out of the swap', [included.value]) } : null;
}
/** The one network fee of a whole-workflow Review. Fees the owner does not pay are not counted; one that cannot be estimated keeps the Review's own ceiling. */
export function reviewNetworkFee(review: EditorExecutionReview): NetworkFeeFact | null {
  const ceiling = reviewBlockView(review).fee, owner = review.groups.filter(group => group.fee?.sponsorship !== 'REQUIRED');
  if (!ceiling) return null;
  if (!owner.length) return { kind: 'STATED', text: ceiling };
  const later = '{0} + later requests, quoted when due', solana = owner.filter(group => group.solanaBatch), priced = owner.filter(group => group.fee);
  if (solana.length && !priced.length) return { kind: 'ESTIMATED', text: said(solana.length < owner.length ? later : '{0}',
    [feeAmountText(solana.reduce((sum, group) => sum + BigInt(group.solanaBatch!.estimatedFeeLamports), 0n).toString(), 'lamports')]) };
  // A fee paid in USDC through Circle has only its cap, and is never added to an amount of ETH.
  if (!priced.length || owner.some(group => !group.fee && group.gasPayment)) return { kind: priced.length || owner.some(group => group.gasPayment) ? 'CEILING' : 'STATED', text: ceiling };
  return { kind: 'ESTIMATED', text: said(priced.length < owner.length ? later : '{0}', [nativeFeeTotals(priced.map(({ chain, fee }) => ({ chain, wei: fee!.estimatedWei }))).map(({ chain, wei }) => feeAmountText(wei, 'wei', null, 'up', chain)).join(' + ')]) };
}
export type NetStep = ReviewStepItem & { /** Not delivered by an earlier step. */ readonly fromWallet: boolean; /** Not spent by a later step. */ readonly stays: boolean };
/** The Review's steps, each with whether its amount leaves the wallet and whether what it delivers stays there: a later step spends an earlier one's delivery. */
export function netSteps(review: EditorExecutionReview): NetStep[] {
  const items = reviewStepItems(review), same = (a: ReviewStepItem['spend'], b: ReviewStepItem['spend']) => Boolean(a && b && a.asset.toLowerCase() === b.asset.toLowerCase());
  return items.map((step, index) => ({ ...step, fromWallet: Boolean(step.spend) && !items.slice(0, index).some(before => same(before.receive, step.spend)),
    stays: Boolean(step.receive) && !items.slice(index + 1).some(after => same(after.spend, step.receive)) }));
}
/** What a step's own spend is called. */
export const SPEND_LABEL: Readonly<Record<string, string>> = { swap: 'You swap', transfer: 'You send', send: 'You send', bridge: 'You send', supply: 'You supply', repay: 'You repay' };
/** A step that spends nothing: its amount comes to the wallet. */
export const DELIVERS = (action: string): boolean => /^(borrow|withdraw)\b/i.test(action);
/** Whether a step's own result comes to the wallet. A send, a supply, a repayment or a pool deposit names what it does with the money instead: never a receipt. */
export const RECEIPT = (label: string): boolean => /\boutput\b|^Estimated BTC$|principal returned$|withdrawal$|collected/i.test(label);
/** A pool deposit's own amounts leave the wallet. */
export const CONTRIBUTION = (label: string): boolean => /pool contribution$/.test(label);
/** What several requests of one card spend (a Batch Payment's payments) is one amount, said once: the first carries the total, the others none. */
export function cardSpends(steps: readonly NetStep[], card: (index: number) => string | null): NetStep[] {
  const key = (step: NetStep) => step.spend && `${card(step.index) ?? step.index}|${step.action}|${step.spend.asset.toLowerCase()}`, seen = new Set<string>();
  return steps.map(step => {
    const own = key(step);
    if (!own || !step.spend) return step;
    if (seen.has(own)) return { ...step, spend: null };
    seen.add(own);
    return { ...step, spend: { ...step.spend, units: steps.filter(item => key(item) === own).reduce((sum, item) => sum + BigInt(item.spend!.units), 0n).toString() } };
  });
}
