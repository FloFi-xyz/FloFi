// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001: the workflow of each Guardian recipe, as steps the engine composes. What this file decides: which steps, in which order, what each one
 * spends, and which one pays for the next. It composes nothing and reads nothing: `server/guardian-prepare.ts` gives it figures it read and has the engine build the result.
 *
 * Each step also says the exact token and amount it must name once it is built (`moves`), and what it must deliver. The engine resolves a token by its symbol in a network's
 * catalog, so the server compares what came out with these, address by address: a workflow about another token that shares a symbol is never handed to an owner.
 *
 * A step that spends what an earlier one delivers is bound to it by the engine's own rule: at most its amount, and never more than what really arrived. Pure.
 */
import { formatAssetAmount } from '@defi-workflow-engine/action-registry';
import { amountWords, preparedStep, type BothLanguages, type StepWords } from './guardian-prepare-text.ts';
import { REPAY_DUST, keepsMargin, withdrawUnits, type LoanAsset, type LoanView } from './lending-restore.ts';
import type { RebalancePlan, TickRange } from './liquidity-rebalance.ts';

/** A token on one network by its own address (lower case on EVM; native SOL by its wrapped mint, as the engine names it). */
export type DraftToken = { readonly chain: string; readonly network: string; readonly address: string; readonly symbol: string; readonly decimals: number };
export type DraftMove = { readonly token: DraftToken; readonly units: bigint };
export type DraftStep = {
  /** A strategy step as the engine reads it, without its version. */ readonly strategy: Readonly<Record<string, unknown>>;
  readonly words: BothLanguages;
  /** Exactly what the built step must name as its amounts. */ readonly moves: readonly DraftMove[];
  /** What it must deliver to the owner's wallet for a later step, or null. */ readonly delivers: DraftToken | null;
  /** Of a new position: its range, and the fee of its pool. */ readonly range?: TickRange & { readonly feeTier: number };
};
/** `bindings`: each step is paid by what the named earlier one delivers. */
export type Draft = { readonly steps: readonly DraftStep[]; readonly bindings: readonly { readonly step: number; readonly amountFrom: number }[] };
export const draftStrategy = ({ steps, bindings }: Draft): unknown => steps.length === 1 ? { version: 1, ...steps[0]!.strategy }
  : { version: 2, steps: steps.map(step => step.strategy), ...bindings.length ? { bindings } : {} };
const text = ({ token, units }: DraftMove): string => formatAssetAmount(units.toString(), token.decimals);

/** A lending market as a step names it. `label`: how a person knows it ("Aave V3 (Base)", "Kamino Lend"). */
export type LendingPlace = { readonly label: string } & ({ readonly protocol: 'aave-v3' }
  /** `market`: FloFi's Solana market id. `position`: the obligation or vault position; null for an Earn deposit, or for a wallet's own first obligation. */
  | { readonly protocol: 'kamino-lend' | 'jupiter-lend'; readonly market: string; readonly position: string | null });
const LENDING_WORDS: Readonly<Record<'repay' | 'supply' | 'collateral' | 'withdraw', StepWords>> = { repay: 'REPAY', supply: 'SUPPLY', collateral: 'ADD_COLLATERAL', withdraw: 'WITHDRAW' };
/** `whole`: everything the position holds, which only a Solana market takes as one instruction. `owner`: the wallet itself, which every step serves and nobody else. */
export function lendingStep(kind: keyof typeof LENDING_WORDS, place: LendingPlace, move: DraftMove, owner: string, whole = false): DraftStep {
  const action = kind === 'collateral' ? 'supply' : kind, { token } = move, named = { action, network: token.network, asset: token.symbol, amount: text(move) };
  // On Aave a withdrawal goes to the wallet that signs it: there is nobody to name.
  const strategy = place.protocol === 'aave-v3' ? { ...named, ...action === 'withdraw' ? {} : { beneficiary: owner } }
    : { ...named, protocol: place.protocol === 'kamino-lend' ? 'kamino' : place.protocol, market: place.market, ...whole ? { mode: 'FULL' } : {}, ...place.position ? { position: place.position } : {} };
  return { strategy, words: preparedStep(LENDING_WORDS[kind], amountWords(move.units, token), place.label), moves: [move], delivers: action === 'withdraw' ? token : null };
}
/** The address the engine gives the native coin of an EVM network. A swap names that coin by its symbol: the router wraps what is sold and unwraps what is bought. */
export const EVM_NATIVE_ADDRESS = '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';
/** A token by its address and decimals, so its symbol can stand for no other. The engine writes the ones it registers by their symbol. */
const swapAsset = (token: DraftToken): string => token.address === EVM_NATIVE_ADDRESS ? token.symbol : `${token.address}@${token.decimals}`;
export const swapStep = (move: DraftMove, to: DraftToken, slippageBps: number): DraftStep => ({ moves: [move], delivers: to,
  words: preparedStep('SWAP', amountWords(move.units, move.token), to.symbol),
  strategy: { action: 'swap', network: move.token.network, inputAsset: swapAsset(move.token), outputAsset: swapAsset(to), amount: text(move), slippageBps } });
/** `names`: the two networks as a person knows them. */
export const bridgeStep = (move: DraftMove, to: DraftToken, names: readonly [string, string]): DraftStep => ({ moves: [move], delivers: to,
  words: preparedStep('BRIDGE', amountWords(move.units, move.token), ...names),
  strategy: { action: 'bridge', sourceNetwork: move.token.network, destinationNetwork: to.network, asset: move.token.symbol, outputAsset: to.symbol, amount: text(move) } });
/** A bridge that delivers another asset than the one it takes: the route itself converts it. `names`: the two networks as a person knows them. */
export const sendStep = (move: DraftMove, to: DraftToken, names: readonly [string, string]): DraftStep => ({ ...bridgeStep(move, to, names), words: preparedStep('SEND_AS', amountWords(move.units, move.token), ...names, to.symbol) });
/** `words`: the range as the owner reads it. `feeTier`: null on Orca, whose pool alone says it (`poolFee`). */
export function openStep(tokens: readonly [DraftToken, DraftToken], maxima: readonly [bigint, bigint], range: TickRange, feeTier: number | null, poolFee: number, slippageBps: number,
  words: BothLanguages): DraftStep {
  const moves = [{ token: tokens[0], units: maxima[0] }, { token: tokens[1], units: maxima[1] }] as const;
  return { words, moves, delivers: null, range: { ...range, feeTier: poolFee },
    strategy: { action: 'add_liquidity', network: tokens[0].network, maxAmounts: { [tokens[0].symbol]: text(moves[0]), [tokens[1].symbol]: text(moves[1]) },
      range: { unit: 'tick', lower: String(range.tickLower), upper: String(range.tickUpper) }, ...feeTier === null ? {} : { feeTier }, slippageBps } };
}
/** The second workflow of a rebalance: the swap its split needs, if any, and the new position, which takes of the bought coin only what that swap delivers. */
export function rebalanceDraft(tokens: readonly [DraftToken, DraftToken], plan: RebalancePlan, open: DraftStep, slippageBps: number): Draft {
  const { swap } = plan;
  return swap === null ? { steps: [open], bindings: [] }
    : { steps: [swapStep({ token: tokens[swap.sells], units: swap.amountIn }, tokens[swap.sells === 0 ? 1 : 0], slippageBps), open], bindings: [{ step: 1, amountFrom: 0 }] };
}
/** Each step after the first is paid by the one before it: withdraw, bridge, supply. */
export const chained = (steps: readonly DraftStep[]): Draft => ({ steps, bindings: steps.slice(1).map((_, index) => ({ step: index + 1, amountFrom: index })) });

// ── Which one, and how much ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * One of several ways to do the same thing, and never one picked in silence: the only one there is, or the only one this wallet can pay for. CHOOSE: several can, and the owner
 * says which. SHORT: the wallet can pay for none. `held` null: a balance that was not read, which is neither enough nor too little.
 */
export type Funding<T> = { readonly kind: 'ONE'; readonly option: T } | { readonly kind: 'CHOOSE'; readonly options: readonly T[] } | { readonly kind: 'SHORT' | 'UNREAD' };
export function fundedBy<T extends { readonly units: bigint }>(options: readonly T[], held: (option: T) => bigint | null): Funding<T> {
  const balances = options.map(held), paid = options.filter((option, i) => balances[i] !== null && balances[i]! >= option.units), [first] = paid;
  if (paid.length > 1) return { kind: 'CHOOSE', options: paid };
  // One can be paid, and one that nobody read perhaps too: then there would be something to choose.
  if (balances.some(balance => balance === null)) return { kind: 'UNREAD' };
  return first ? { kind: 'ONE', option: first } : { kind: 'SHORT' };
}
/** `whole`: the position's own "everything", in one instruction. `limits`: why less than the deposit comes out. */
export type WithdrawOption = { readonly item: LoanAsset; readonly units: bigint; readonly whole: boolean;
  readonly limits: readonly ('GUARDIAN_LIMIT_DUST' | 'GUARDIAN_LIMIT_MARGIN_KEPT' | 'GUARDIAN_LIMIT_MARKET_LIQUIDITY')[] };
/**
 * What each deposit can give back now. Without a debt, all of it (Aave rounds shares, so FloFi's withdrawal there always leaves a trace). With one, only what leaves the loan
 * FloFi's margin, and nothing at all when the loan does not have it, not even a deposit that backs nothing: a proposal FloFi makes by itself stays clear of a loan at risk (the owner's own Aave withdrawal of one is accepted). `aave`: whether the market is Aave.
 */
export function withdrawOptions(view: LoanView, aave: boolean): readonly WithdrawOption[] {
  const { loan } = view, owes = loan.debt > 0n, margin = keepsMargin(loan);
  return [...view.collateral, ...view.idle].flatMap(item => {
    const { units: held } = item.leg, allowed = !owes ? held : !margin ? 0n : view.collateral.includes(item) ? withdrawUnits(loan, item.leg) : held;
    // All but the trace, where nearly all of it may leave.
    const leaves = aave && allowed > held - REPAY_DUST ? held - REPAY_DUST : allowed, units = item.gives !== null && item.gives < leaves ? item.gives : leaves;
    if (units <= 0n) return [];
    return [{ item, units, whole: !aave && !owes && units === held, limits: [...units < leaves ? ['GUARDIAN_LIMIT_MARKET_LIQUIDITY' as const] : [],
      ...allowed < held ? ['GUARDIAN_LIMIT_MARGIN_KEPT' as const] : [], ...aave && units === held - REPAY_DUST ? ['GUARDIAN_LIMIT_DUST' as const] : []] }];
  });
}
/** What is free of a balance: never what its owner keeps, the native coin a network needs for fees, or what open work still needs. 0 when nothing is. */
export function freeOf(balance: bigint, kept: { readonly keep: bigint; readonly reserve: bigint; readonly committed: bigint }): bigint {
  const free = balance - kept.keep - kept.reserve - kept.committed;
  return free > 0n ? free : 0n;
}
/** The least a wallet has to hand over for `net` to arrive after FloFi's fee is taken from it (`platform-fee/policy.ts`: rounded down, out of the amount). */
export function grossOf(net: bigint, feeBps: bigint): bigint {
  const arrives = (gross: bigint) => gross - gross * feeBps / 10_000n;
  // The quotient is at most a unit away from it, on either side.
  let gross = net * 10_000n / (10_000n - feeBps);
  while (arrives(gross) < net) gross += 1n;
  while (gross > 0n && arrives(gross - 1n) >= net) gross -= 1n;
  return gross;
}
