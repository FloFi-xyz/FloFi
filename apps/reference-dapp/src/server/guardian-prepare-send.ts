// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-CLAIM-AND-YIELD-AUTOMATION-001: the fees of a position on Solana collected, and then exactly what that collection paid sent to Arbitrum One, where the bridge delivers it as ETH.
 *
 * Two workflows, for the reason a rebalance is two: what a collection pays is only known once it paid.
 *   step 1 of 2   the collection. It is offered only when step 2 could be built with the fees of now, on flows this deployment has on, and when sending them is worth it
 *   step 2 of 2   one bridge for each token the collection paid, for the amount its own reconciled record states. Never the principal, the rest of the balance or an estimate
 *
 * SOL and USDC are sent apart because a step is paid by one thing: a swap in between would have to be topped up from the wallet. The route converts each on the way, so nothing has to be
 * signed, and no ETH is needed, on Arbitrum. FloFi signs nothing: the owner signs the collection and then each bridge.
 *
 * Which of the two is next is read each time from the owner's own records and is kept nowhere. What was collected is sent once: a swap or a bridge that took one of the coins since, whatever
 * ran it, one that is on its way, and a balance that no longer holds it all, each end the offer. A bridge whose money came back whole on Solana does not.
 */
import { SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import { validateAuthoringWorkflow } from '@defi-workflow-engine/reference-linter';
import type { PreparedWorkflowView } from '../automations/views.ts';
import { amountWords, decimalWords, preparedFigure, preparedStep, type GuardianLimitCode } from '../domain/guardian-prepare-text.ts';
import { EVM_NATIVE_ADDRESS, freeOf, sendStep, type Draft, type DraftMove, type DraftToken } from '../domain/guardian-workflow.ts';
import type { LiquidityPositionToken, LiquidityPositionView } from '../domain/liquidity-positions.ts';
import { nativeReserveOf } from '../domain/native-reserve.ts';
import { dappReviewContext } from '../engine/strategy-engine.ts';
import { check, networkName, recipeOf, viewOf, type Preparation } from './guardian-prepare-build.ts';
import { bothWords, feesOf, pairOf, poolFlow, positionCommand, readPosition, soldSince } from './guardian-prepare-pools.ts';
import { isNativeSol, refuse, tokenAt } from './guardian-prepare-reads.ts';
import { bridgedAfter, readExit, type ExitedPosition, type ExitReceipt } from './position-exit-receipt.ts';

type Pair = readonly [bigint, bigint];
type Tokens = { readonly token0: LiquidityPositionToken; readonly token1: LiquidityPositionToken };
const ARBITRUM = 'eip155:42161', PROTOCOLS = { 'Orca Whirlpools': 'ORCA', 'Meteora DLMM': 'METEORA' } as const;
/** As long as an alert waits for its owner. A collection of before was made for something else. */
const COLLECTED_WITHIN_MS = 72 * 3_600_000;
/** A quote that says there is no way for this amount, as opposed to one that did not come. */
const NO_WAY: ReadonlySet<string> = new Set(['BRIDGE_NO_ROUTE', 'BRIDGE_BELOW_MINIMUM', 'BRIDGE_ABOVE_MAXIMUM', 'BRIDGE_INSUFFICIENT_LIQUIDITY']);
const eth: DraftToken = { ...tokenAt(ARBITRUM, { symbol: 'ETH', address: EVM_NATIVE_ADDRESS, decimals: 18 }) };

type Leg = { readonly move: DraftMove; /** Decimal ETH the best quote expects; null: no quote came. */ readonly arrives: string | null; /** USD; null: not known. */ readonly cost: number | null };
type Sending = { readonly draft: Draft; readonly legs: readonly Leg[]; readonly left: Pair; readonly command: PreparedWorkflowView['command'] };
/**
 * Step 2 for these amounts: what of each can be sent, what each would arrive as, and the whole of it built and checked by the engine. A token whose bridge would cost more than half of it stays in
 * the wallet. `collected`: they are in the balance already.
 */
async function sending(context: Preparation, { token0, token1 }: Tokens, amounts: Pair, collected: boolean): Promise<Sending> {
  const { reads, chain } = context, tokens = [token0, token1].map(token => tokenAt(chain, token)) as [DraftToken, DraftToken], names = [networkName(chain), networkName(ARBITRUM)] as const;
  const moves = await Promise.all(tokens.map(async (token, i): Promise<DraftMove> => {
    if (!isNativeSol(token) || amounts[i]! === 0n) return { token, units: amounts[i]! };
    // SOL also pays for its own network: what the wallet keeps for fees is not sent.
    const held = await reads.held(token, true) ?? refuse('GUARDIAN_PREPARE_BALANCE_UNREADABLE'), reserve = nativeReserveOf('solana') ?? refuse('GUARDIAN_PREPARE_UNAVAILABLE');
    const free = freeOf(held + (collected ? 0n : amounts[i]!), { keep: 0n, reserve, committed: 0n });
    return { token, units: free < amounts[i]! ? free : amounts[i]! };
  }));
  const quoted = await Promise.all(moves.filter(({ units }) => units > 0n).map(async move => {
    const alone: Draft = { steps: [sendStep(move, eth, names)], bindings: [] }, { composed } = await check(context, alone), workflow = composed.steps[0]!.workflow, node = workflow.nodes.find(item => !item.actionType.startsWith('mock-'))!;
    const quote = await reads.bridgeQuote(validateAuthoringWorkflow(workflow, dappReviewContext()), node.nodeId);
    if (!quote?.ok) return { move, arrives: null, cost: null, worth: !(quote && NO_WAY.has(quote.code)) };
    const [paid, got] = [quote.estimate.usd?.input, quote.estimate.usd?.output].map(value => value ? Number(value) : NaN) as [number, number], cost = Number.isFinite(paid) && Number.isFinite(got) ? Math.max(0, paid - got) : null;
    return { move, arrives: quote.estimate.expected, cost, worth: cost === null || cost * 2 <= paid };
  }));
  const legs = quoted.filter(leg => leg.worth);
  if (!legs.length) return refuse(quoted.length ? 'GUARDIAN_PREPARE_COSTS_TOO_HIGH' : 'GUARDIAN_PREPARE_WALLET_SHORT');
  const draft: Draft = { steps: legs.map(({ move }) => sendStep(move, eth, names)), bindings: [] }, { command } = await check(context, draft);
  const sent = (i: 0 | 1) => legs.find(({ move }) => move.token === tokens[i])?.move.units ?? 0n;
  return { draft, legs, left: [amounts[0] - sent(0), amounts[1] - sent(1)], command };
}
/** What it would arrive as and cost, where every quote came; otherwise that is known at Simulate. */
function outlook({ legs }: Sending) {
  if (legs.some(({ arrives }) => arrives === null)) return [];
  const units = legs.reduce((sum, { arrives }) => { const [whole = '0', fraction = ''] = arrives!.split('.'); return sum + BigInt(whole + fraction.padEnd(18, '0').slice(0, 18)); }, 0n);
  const cost = legs.every(leg => leg.cost !== null) ? legs.reduce((sum, leg) => sum + leg.cost!, 0) : null;
  return [preparedFigure('ARRIVES', amountWords(units, eth), 'ESTIMATE'), ...cost === null ? [] : [preparedFigure('BRIDGE_COST', { EN: `$${decimalWords(cost.toFixed(2)).EN}`, PT: `US$ ${decimalWords(cost.toFixed(2)).PT}` }, 'ESTIMATE')]];
}
const staying = ({ left }: Sending): readonly GuardianLimitCode[] => left.some(units => units > 0n) ? ['GUARDIAN_LIMIT_PART_STAYS'] : [];

/** Whether what this collection paid is still there to be sent. */
async function unsent(context: Preparation, paid: ExitReceipt): Promise<'YES' | 'MOVED' | 'PENDING' | 'SPENT'> {
  const { reads, chain } = context, since = paid.reviewedAt === null ? null : new Date(paid.reviewedAt), { records, all } = await reads.records('crosschain-universal', since), bridges = records.map(record => bridgedAfter(record, paid));
  if (bridges.includes('MOVED')) return 'MOVED';
  if (bridges.includes('PENDING')) return 'PENDING';
  // A run that was not read may be the one that sent it.
  if (!all) return refuse('GUARDIAN_PREPARE_RUNS_UNREADABLE');
  if (await soldSince(context, paid)) return 'MOVED';
  const held = await Promise.all([paid.token0, paid.token1].map(async token => { const own = tokenAt(chain, token); return await reads.held(own, isNativeSol(own)) ?? refuse('GUARDIAN_PREPARE_BALANCE_UNREADABLE'); }));
  return paid.received.some((units, i) => held[i]! < units) ? 'SPENT' : 'YES';
}
const ENDED = { MOVED: 'GUARDIAN_PREPARE_COLLECT_MOVED', PENDING: 'GUARDIAN_PREPARE_COLLECT_MOVING', SPENT: 'GUARDIAN_PREPARE_COLLECT_SPENT' } as const;

export async function collectBridge(context: Preparation): Promise<PreparedWorkflowView> {
  const { chain, owner, reads, now, target, second } = context;
  recipeOf(context, 'COLLECT_BRIDGE');
  const protocol = PROTOCOLS[target.protocol as keyof typeof PROTOCOLS] ?? refuse('GUARDIAN_PREPARE_TARGET_INVALID'), { view, proved, observedAt, positionId } = await readPosition(context);
  const { records, all } = await reads.records(poolFlow(chain, protocol)), position: ExitedPosition = { protocol, chain, positionId, owner: owner.address };
  const collections = records.flatMap(record => readExit(record, position, now, 'COLLECT') ?? []);
  // Two at once could both be taken for the same fees.
  if (collections.some(read => read.state === 'PENDING')) return refuse('GUARDIAN_PREPARE_COLLECT_PENDING');
  const recent = (at: string | null) => at !== null && now.getTime() - Date.parse(at) <= COLLECTED_WITHIN_MS;
  const last = collections.flatMap(read => read.state === 'DELIVERED' ? [read.receipt] : []).sort((a, b) => b.at - a.at)[0], paid = last && recent(last.reviewedAt) && last.received.some(units => units > 0n) ? last : undefined;
  // One that was proven since, however long ago, settles what an older one left open.
  if (collections.some(read => read.state === 'UNPROVEN' && (!last || read.since === null || read.since >= last.at))) return refuse('GUARDIAN_PREPARE_COLLECT_UNPROVEN');
  const state = paid ? await unsent(context, paid) : null;
  if (paid && state === 'YES') return stepTwo(context, paid);
  if (state === 'PENDING') return refuse(ENDED.PENDING);
  // Only the second half was asked for, or there is nothing new to collect: what became of the last one is the answer.
  const fees = view && feesOf(view), due = view?.operations.includes('COLLECT') && fees!.amounts.some(units => units > 0n);
  if (second || !view || !due) return refuse(state ? ENDED[state as keyof typeof ENDED] : !all ? 'GUARDIAN_PREPARE_RUNS_UNREADABLE'
    // Nothing recorded is not nothing earned: where the exact fees could not be read, that is what is said.
    : second ? 'GUARDIAN_PREPARE_COLLECT_NONE' : view ? fees!.exact || !view.operations.includes('COLLECT') ? 'GUARDIAN_PREPARE_NOTHING_TO_COLLECT' : 'GUARDIAN_PREPARE_POSITION_UNREADABLE' : proved ? 'GUARDIAN_PREPARE_POSITION_NOT_FOUND' : 'GUARDIAN_PREPARE_POSITION_UNREADABLE');
  return stepOne(context, view, observedAt);
}
async function stepOne(context: Preparation, view: LiquidityPositionView, observedAt: string): Promise<PreparedWorkflowView> {
  const command = await positionCommand(context, view, 'COLLECT'), { amounts, exact } = feesOf(view), next = await sending(context, view, amounts, false);
  // Nothing of step 2 is offered yet. It is built only to know that it can be, and what it would cost.
  return viewOf(context, command, [preparedStep('COLLECT', pairOf(context.chain, view))], { observedAt, stage: { step: 1, of: 2 },
    limits: ['GUARDIAN_LIMIT_SEND_LATER', ...exact ? [] : ['GUARDIAN_LIMIT_FEES_MAY_BE_MORE' as const], ...staying(next), 'GUARDIAN_LIMIT_COSTS_AT_SIMULATE'],
    figures: [preparedFigure('FEES', bothWords(view, amounts), exact ? 'EXACT' : 'ESTIMATE'), ...outlook(next)] });
}
async function stepTwo(context: Preparation, paid: ExitReceipt): Promise<PreparedWorkflowView> {
  const next = await sending(context, paid, paid.received, true), sent = [next.left[0], next.left[1]].map((left, i) => paid.received[i]! - left) as unknown as Pair;
  return viewOf(context, next.command, next.draft.steps.map(step => step.words), { observedAt: context.now.toISOString(), stage: { step: 2, of: 2 }, limits: ['GUARDIAN_LIMIT_SIGN_EACH', 'GUARDIAN_LIMIT_BRIDGE', ...staying(next)],
    figures: [preparedFigure('COLLECTED', bothWords(paid, paid.received), 'EXACT'), preparedFigure('SENT', bothWords(paid, sent), 'EXACT'), ...outlook(next),
      ...next.left.some(units => units > 0n) ? [preparedFigure('LEFT', bothWords(paid, next.left), 'EXACT')] : []] });
}
/** The coins a collection on Solana pays, for whoever has to name them. */
export const COLLECTED_COINS = [SOLANA_MAINNET_TOKENS.SOL.symbol, SOLANA_MAINNET_TOKENS.USDC.symbol] as const;
