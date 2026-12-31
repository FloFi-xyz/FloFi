// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-CLAIM-AND-YIELD-AUTOMATION-001: the fees of a position on Solana collected, and then exactly what that collection paid sent to Arbitrum One, where the bridge delivers it as ETH.
 *
 * Two workflows, for the reason a rebalance is two: what a collection pays is only known once it paid.
 *   step 1 of 2   the collection. It is offered only when step 2 could be built with the fees of now, on flows this deployment has on, and it says what sending them would cost
 *   step 2 of 2   one bridge for each token the collection paid, for the amount its own reconciled record states. Never the principal, the rest of the balance or an estimate
 *
 * SOL and USDC are sent apart because a step is paid by one thing: a swap in between would have to be topped up from the wallet. The route converts each on the way, so nothing has to be
 * signed, and no ETH is needed, on Arbitrum. FloFi signs nothing: the owner signs the collection and then each bridge.
 *
 * Which of the two is next is read each time from the owner's own records and is kept nowhere. What was collected is sent once, coin by coin: a swap or a bridge that took one of them since, whatever
 * ran it, and a balance that no longer holds it, end the offer of that coin, and one not confirmed yet ends it all until it is. One that names no collection ends it all too. A bridge whose money came back whole on Solana does not.
 *
 * BUILD-FLOFI-PRODUCT-RELIABILITY-003 (P01): the workflow of step 2 names the collection it sends (`collectionKey`), so a bridge of another position's fees, in the same coins, is never taken for this
 * one's. Two tabs can both be offered it. Only one of them gets to the wallet: the bridge service holds each coin of a collection for one run (`claimCollected`, `universal-router/service.ts`).
 */
import { createHash } from 'node:crypto';
import { SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import { validateAuthoringWorkflow } from '@defi-workflow-engine/reference-linter';
import type { PreparedWorkflowView } from '../automations/views.ts';
import { collectionOfWorkflow } from '../domain/collected-fees.ts';
import { amountWords, decimalWords, preparedFigure, preparedStep, type GuardianLimitCode, type GuardianPrepareCode } from '../domain/guardian-prepare-text.ts';
import { EVM_NATIVE_ADDRESS, freeOf, sendStep, type Draft, type DraftMove, type DraftToken } from '../domain/guardian-workflow.ts';
import type { LiquidityPositionToken, LiquidityPositionView } from '../domain/liquidity-positions.ts';
import { nativeReserveOf } from '../domain/native-reserve.ts';
import { dappReviewContext } from '../engine/strategy-engine.ts';
import { check, networkName, recipeOf, viewOf, type Preparation } from './guardian-prepare-build.ts';
import { bothWords, feesOf, pairOf, poolFlow, positionCommand, readPosition, soldSince } from './guardian-prepare-pools.ts';
import { isNativeSol, refuse, Refusal, tokenAt } from './guardian-prepare-reads.ts';
import { bridgedAfter, readExit, type ExitedPosition, type ExitReceipt } from './position-exit-receipt.ts';

type Pair = readonly [bigint, bigint];
type Tokens = { readonly token0: LiquidityPositionToken; readonly token1: LiquidityPositionToken };
const ARBITRUM = 'eip155:42161', PROTOCOLS = { 'Orca Whirlpools': 'ORCA', 'Meteora DLMM': 'METEORA' } as const;
/** As long as an alert waits for its owner. A collection of before was made for something else. */
const COLLECTED_WITHIN_MS = 72 * 3_600_000;
/** A quote that says there is no way for this amount, as opposed to one that did not come. */
const NO_WAY: ReadonlySet<string> = new Set(['BRIDGE_NO_ROUTE', 'BRIDGE_BELOW_MINIMUM', 'BRIDGE_ABOVE_MAXIMUM', 'BRIDGE_INSUFFICIENT_LIQUIDITY']);
/** What says that an amount stays in the wallet for now: no route takes it, or the network's own fees need it. */
const STAYS: ReadonlySet<string> = new Set(['GUARDIAN_PREPARE_SEND_NO_ROUTE', 'GUARDIAN_PREPARE_WALLET_SHORT']);
const eth: DraftToken = { ...tokenAt(ARBITRUM, { symbol: 'ETH', address: EVM_NATIVE_ADDRESS, decimals: 18 }) };

type Leg = { readonly move: DraftMove; /** Decimal ETH the best quote expects; null: no quote came. */ readonly arrives: string | null;
  /** USD: what the quote takes, and what it takes it from. null: not known. */ readonly cost: { readonly takes: number; readonly from: number } | null };
type Sending = { readonly draft: Draft; readonly legs: readonly Leg[]; readonly left: Pair; readonly command: PreparedWorkflowView['command'] };
/**
 * Step 2 for these amounts: what of each can be sent, what each would arrive as and cost, and the whole of it built and checked by the engine. Whether that cost is worth it is its owner's to say: it is
 * shown here, and again in each Review, before anything is signed. A token no route takes now stays in the wallet. `collected`: they are in the balance already.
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
    if (!quote?.ok) return { move, arrives: null, cost: null, route: !(quote && NO_WAY.has(quote.code)) };
    const [paid, got] = [quote.estimate.usd?.input, quote.estimate.usd?.output].map(value => value ? Number(value) : NaN) as [number, number];
    return { move, arrives: quote.estimate.expected, cost: Number.isFinite(paid) && Number.isFinite(got) ? { takes: Math.max(0, paid - got), from: paid } : null, route: true };
  }));
  const legs = quoted.filter(leg => leg.route);
  if (!legs.length) return refuse(quoted.length ? 'GUARDIAN_PREPARE_SEND_NO_ROUTE' : 'GUARDIAN_PREPARE_WALLET_SHORT');
  const draft: Draft = { steps: legs.map(({ move }) => sendStep(move, eth, names)), bindings: [] }, { command } = await check(context, draft);
  const sent = (i: 0 | 1) => legs.find(({ move }) => move.token === tokens[i])?.move.units ?? 0n;
  return { draft, legs, left: [amounts[0] - sent(0), amounts[1] - sent(1)], command };
}
const usd = (value: number) => { const { EN, PT } = decimalWords(value.toFixed(2)); return { EN: `$${EN}`, PT: `US$ ${PT}` }; };
/** What it would arrive as and what each bridge takes of what it is sent, where every quote came; otherwise that is known at Simulate. */
function outlook({ legs }: Sending) {
  if (legs.some(({ arrives }) => arrives === null)) return [];
  const units = legs.reduce((sum, { arrives }) => { const [whole = '0', fraction = ''] = arrives!.split('.'); return sum + BigInt(whole + fraction.padEnd(18, '0').slice(0, 18)); }, 0n);
  const costs = legs.flatMap(({ move, cost }) => { if (!cost) return []; const [takes, from] = [usd(cost.takes), usd(cost.from)], [en, pt] = legs.length > 1 ? [` in ${move.token.symbol}`, ` em ${move.token.symbol}`] : ['', '']; return [{ EN: `${takes.EN} of ${from.EN}${en}`, PT: `${takes.PT} de ${from.PT}${pt}` }]; });
  return [preparedFigure('ARRIVES', amountWords(units, eth), 'ESTIMATE'), ...costs.length < legs.length ? [] : [preparedFigure('BRIDGE_COST', { EN: costs.map(cost => cost.EN).join(' + '), PT: costs.map(cost => cost.PT).join(' + ') }, 'ESTIMATE')]];
}
const staying = ({ left }: Sending): readonly GuardianLimitCode[] => left.some(units => units > 0n) ? ['GUARDIAN_LIMIT_PART_STAYS'] : [];

/** What one collection is called wherever its fees go (`domain/collected-fees.ts`): made from the run that paid it, so two positions, or two collections of one position, never share it. */
const collectionKey = ({ protocol, chain, positionId, owner, run }: ExitReceipt): string => createHash('sha256').update(JSON.stringify(['collection', protocol, chain, positionId, owner, run])).digest('hex').slice(0, 32);
/** Of each coin of a collection: FREE, all of it is here and nothing of it was sent. MOVED, PENDING: what a run did with it (`bridgedAfter`, `soldSince`). SPENT: the wallet has less. null: it paid none. */
type Kept = 'FREE' | 'MOVED' | 'PENDING' | 'SPENT' | null;
/** What became of what this collection paid, one coin at a time: a bridge of one of them that failed, or that nobody started, does not take the other with it. */
async function kept(context: Preparation, paid: ExitReceipt): Promise<readonly [Kept, Kept]> {
  const { reads, chain, now } = context, since = paid.reviewedAt === null ? null : new Date(paid.reviewedAt), { records, all } = await reads.records('crosschain-universal', since), key = collectionKey(paid);
  // The same collection as if it had paid only this coin.
  const coins = [paid.token0, paid.token1].map(token => ({ token, only: { ...paid, token0: token, token1: token } })), paying = (i: number) => paid.received[i]! > 0n;
  const sent = coins.map(({ only }, i) => paying(i) ? records.map(record => bridgedAfter(record, only, now, key)) : []);
  // One that names no collection (made by hand, or before collections had a name) can have the other coin among its next steps, and nothing holds that one: it ends the offer of both.
  const nameless = records.flatMap((record, i) => collectionOfWorkflow((record as { workflow?: object } | null)?.workflow) === null ? sent.map(read => read[i] ?? null) : []);
  const bridged = sent.map((read, i): Kept => { const all = paying(i) ? [...read, ...nameless] : []; return all.includes('MOVED') ? 'MOVED' : all.includes('PENDING') ? 'PENDING' : null; });
  // A run that was not read may be the one that sent it.
  if (!all && bridged.some((state, i) => paying(i) && state === null)) return refuse('GUARDIAN_PREPARE_RUNS_UNREADABLE');
  const open = (i: number) => paying(i) && bridged[i] === null, sold = open(0) || open(1) ? await soldSince(context, paid) : false;
  return await Promise.all(coins.map(async ({ token, only }, i): Promise<Kept> => {
    if (!open(i)) return bridged[i]!;
    if (sold && await soldSince(context, only)) return 'MOVED';
    const own = tokenAt(chain, token), held = await reads.held(own, isNativeSol(own)) ?? refuse('GUARDIAN_PREPARE_BALANCE_UNREADABLE');
    return held < paid.received[i]! ? 'SPENT' : 'FREE';
  })) as unknown as readonly [Kept, Kept];
}
/** Why nothing of it is sent now; null when some of it can be. While a bridge of it was sent and is not confirmed on Solana, the other coin waits. */
const endOf = (coins: readonly Kept[]): 'GUARDIAN_PREPARE_COLLECT_MOVING' | 'GUARDIAN_PREPARE_COLLECT_MOVED' | 'GUARDIAN_PREPARE_COLLECT_SPENT' | null =>
  coins.includes('PENDING') ? 'GUARDIAN_PREPARE_COLLECT_MOVING' : coins.includes('FREE') ? null : coins.includes('MOVED') ? 'GUARDIAN_PREPARE_COLLECT_MOVED' : 'GUARDIAN_PREPARE_COLLECT_SPENT';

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
  const coins = paid ? await kept(context, paid) : null;
  let ended: GuardianPrepareCode | null = coins && endOf(coins);
  if (paid && coins && !ended) try { return await stepTwo(context, paid, coins); }
  catch (cause) {
    // One of its coins went already, and nothing takes what is left of the other: that is what is said, and no reason to hold back the fees earned since.
    if (!(cause instanceof Refusal) || !STAYS.has(cause.message) || !coins.some(state => state !== null && state !== 'FREE')) throw cause;
    ended = cause.message as GuardianPrepareCode;
  }
  if (ended === 'GUARDIAN_PREPARE_COLLECT_MOVING') return refuse(ended);
  // Only the second half was asked for, or there is nothing new to collect: what became of the last one is the answer.
  const fees = view && feesOf(view), due = view?.operations.includes('COLLECT') && fees!.amounts.some(units => units > 0n);
  if (second || !view || !due) return refuse(ended ? ended : !all ? 'GUARDIAN_PREPARE_RUNS_UNREADABLE'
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
async function stepTwo(context: Preparation, paid: ExitReceipt, coins: readonly Kept[]): Promise<PreparedWorkflowView> {
  // Each coin that can still be sent, for all that the collection paid of it. One that was sent, or used, is no part of this.
  const due = paid.received.map((units, i) => coins[i] === 'FREE' ? units : 0n) as unknown as Pair, next = await sending(context, paid, due, true), sent = next.left.map((left, i) => due[i]! - left) as unknown as Pair, costs = outlook(next);
  const view = viewOf(context, next.command, next.draft.steps.map(step => step.words), { observedAt: context.now.toISOString(), stage: { step: 2, of: 2 },
    limits: ['GUARDIAN_LIMIT_SIGN_EACH', /* The cost is shown already: not said to be known later. */ ...costs.length > 1 ? [] : ['GUARDIAN_LIMIT_BRIDGE' as const], ...staying(next), ...coins.some(state => state !== null && state !== 'FREE') ? ['GUARDIAN_LIMIT_REST_USED' as const] : []],
    figures: [preparedFigure('COLLECTED', bothWords(paid, paid.received), 'EXACT'), preparedFigure('SENT', bothWords(paid, sent), 'EXACT'), ...costs,
      ...next.left.some(units => units > 0n) ? [preparedFigure('LEFT', bothWords(paid, next.left), 'EXACT')] : []] });
  return { ...view, collection: collectionKey(paid) };
}
/** The coins a collection on Solana pays, for whoever has to name them. */
export const COLLECTED_COINS = [SOLANA_MAINNET_TOKENS.SOL.symbol, SOLANA_MAINNET_TOKENS.USDC.symbol] as const;
