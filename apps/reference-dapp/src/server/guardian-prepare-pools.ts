// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001 (P03, P07): what a Guardian prepares for a position in a pool: its fees collected, all of it taken out, or moved around the price.
 *
 * COLLECT and EXIT are the operations of a position FloFi already has, prepared as the Portfolio prepares them.
 *
 * A REBALANCE is two workflows, because what comes out of a position is only known once it came out:
 *   step 1 of 2   the exit of the position. It is offered only while everything step 2 needs is there: tokens FloFi can name, a pool it can open, a range that pool takes now
 *                 (on Orca, with the accounts that keep its ticks), the owner's records readable, and the whole of step 2 built once by the engine with the amounts of now
 *   step 2 of 2   a new position, with the swap its split needs, from exactly what that exit delivered: principal and fees, as the owner's own reconciled record proves them
 * Which of the two is next is read each time from the position and the owner's records, and is kept nowhere. An exit that is on its way, that proved nothing, whose coins
 * were spent or that a later position already used is refused with its own code. So is one whose coins a swap already sold, whatever ran it: the swap of step 2 is a run of its own, and
 * built twice it would sell what was the wallet's before. The rest of the balance and the records of other wallets are never part of it.
 */
import { ORCA_WHIRLPOOLS_MAINNET_LIQUIDITY as ORCA } from '@defi-workflow-engine/action-registry';
import { orcaPriceFromSqrtPrice, uniswapPriceAtSqrt } from '@defi-workflow-engine/reference-compiler';
import type { GuardianRecipe } from '../automations/guardian.ts';
import type { PreparedWorkflowView } from '../automations/views.ts';
import { exactCatalogSymbol, resolveNetworkAsset } from '../domain/asset-catalogs.ts';
import type { Command } from '../domain/commands.ts';
import { amountsWords, amountWords, decimalWords, pairWords, preparedFigure, preparedStep, rangeWords, type BothLanguages, type PreparedFigure } from '../domain/guardian-prepare-text.ts';
import { freeOf, openStep, rebalanceDraft, type Draft, type DraftToken } from '../domain/guardian-workflow.ts';
import { liquidityPositionPoolOf } from '../domain/liquidity-position-choice.ts';
import { isSolanaPositionProtocol, type LiquidityPositionChoice, type LiquidityPositionToken, type LiquidityPositionView } from '../domain/liquidity-positions.ts';
import { newRange, planRebalance, type RangeRead, type RebalancePlan, type RebalancePool, type TickRange } from '../domain/liquidity-rebalance.ts';
import { nativeReserveOf } from '../domain/native-reserve.ts';
import { catalogPoolView, catalogTickRange, orcaTickRange, type CatalogPoolView } from '../domain/pool-range.ts';
import { deploymentGate } from '../platform/index.ts';
import type { FlowName } from '../../backend/flows.ts';
import { catalogNetworkOfChain } from './catalog-networks.ts';
import { check, drawn, feeOf, listTokens, recipeOf, shortOf, swapFeeBps, unitsOf, viewOf, type Checked, type Preparation } from './guardian-prepare-build.ts';
import { isNativeSol, refuse, tokenAt } from './guardian-prepare-reads.ts';
import { readExit, reopenedAfter, soldAfter, type ExitedPosition, type ExitReceipt, type Sale } from './position-exit-receipt.ts';

type Tokens = { readonly token0: LiquidityPositionToken; readonly token1: LiquidityPositionToken };
type Pair = readonly [bigint, bigint];
const COSTS = 'GUARDIAN_LIMIT_COSTS_AT_SIMULATE' as const, EMPTY_NFT = 'GUARDIAN_LIMIT_EMPTY_NFT' as const;
export const bothWords = ({ token0, token1 }: Tokens, [first, second]: Pair): BothLanguages => amountsWords([{ units: first, token: token0 }, { units: second, token: token1 }]);
/** Basis points as a percent: 50 is "0.5%". */
export function slippageWords(bps: number): BothLanguages {
  const hundredths = String(bps % 100).padStart(2, '0').replace(/0+$/, '');
  return decimalWords(`${(bps - bps % 100) / 100}${hundredths ? `.${hundredths}` : ''}`, '%');
}

// ── One position ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** The one flow that opens and closes positions on a network, and keeps their records. */
export const poolFlow = (chain: string, protocol: LiquidityPositionView['ref']['protocol']): FlowName => protocol === 'METEORA' ? 'meteora-liquidity-mainnet' : chain === ORCA.chain ? 'orca-liquidity-mainnet' : catalogNetworkOfChain(chain)?.flows.liquidity ?? refuse('GUARDIAN_PREPARE_TARGET_INVALID');
/** The one flow that swaps on a network. */
const swapFlow = (chain: string): FlowName => chain === ORCA.chain ? 'jupiter-swap' : catalogNetworkOfChain(chain)?.flows.swap ?? refuse('GUARDIAN_PREPARE_TARGET_INVALID');
/** `proved`: the whole wallet was read, so a position that is not listed is not there. */
export type PositionRead = { readonly view: LiquidityPositionView | null; readonly proved: boolean; readonly observedAt: string; readonly positionId: string };
export async function readPosition({ reads, target, chain, now }: Preparation): Promise<PositionRead> {
  const { protocol, positionId } = target, prefix = `${chain}:${protocol}:`;
  if (protocol === 'Raydium CLMM') return refuse('GUARDIAN_PREPARE_POSITION_READ_ONLY');
  if (protocol !== 'Uniswap V3' && protocol !== 'Orca Whirlpools' && protocol !== 'Meteora DLMM' || !positionId?.startsWith(prefix)) return refuse('GUARDIAN_PREPARE_TARGET_INVALID');
  const scan = await reads.scan(protocol, chain), id = positionId.slice(prefix.length), found = scan.positions.find(item => item.type === 'LIQUIDITY' && item.id === id);
  // Listed without the facts an operation needs: it is there, and it was not read.
  if (found && !found.liquidity) return refuse('GUARDIAN_PREPARE_POSITION_UNREADABLE');
  return { view: found?.liquidity ?? null, proved: scan.status === 'COMPLETE', observedAt: scan.observedAt ?? now.toISOString(), positionId: id };
}
/** What collecting pays: exactly, where the protocol itself was asked; at least what it recorded, where it was not. */
export function feesOf(view: LiquidityPositionView): { readonly amounts: Pair; readonly exact: boolean } {
  const [first, second] = view.collectable ?? view.recordedOwed;
  return { amounts: [unitsOf(first) ?? 0n, unitsOf(second) ?? 0n], exact: view.collectable !== null };
}
/** What comes out of all of it at the pool's price now, fees included. */
function returnsOf(view: LiquidityPositionView): Pair {
  const [first, second] = view.principal.map(unitsOf), { amounts } = feesOf(view);
  return first == null || second == null ? refuse('GUARDIAN_PREPARE_POSITION_UNREADABLE') : [first + amounts[0], second + amounts[1]];
}
/** COLLECT, or all of it. An Orca exit also closes the position; a Uniswap one keeps the empty NFT, because burning it is its owner's own choice in the editor. */
const choiceOf = ({ ref }: LiquidityPositionView, operation: 'COLLECT' | 'EXIT'): LiquidityPositionChoice =>
  ({ position: ref, operation, partBps: null, close: operation === 'EXIT' && isSolanaPositionProtocol(ref.protocol) });
/** The position's own command: its pool, its exact range and the operation. It runs through the pool's flow, so that is the gate asked. */
export async function positionCommand(context: Preparation, view: LiquidityPositionView, operation: 'COLLECT' | 'EXIT', slippageBps?: number): Promise<Command> {
  const { reads, chain, owner } = context;
  if (!view.manageable.ok || view.ref.owner !== owner.address || view.ref.chain !== chain) return refuse('GUARDIAN_PREPARE_POSITION_READ_ONLY');
  if (!view.operations.includes(operation)) return refuse(operation === 'COLLECT' ? 'GUARDIAN_PREPARE_NOTHING_TO_COLLECT' : 'GUARDIAN_PREPARE_STEP_UNSUPPORTED');
  const listed = await listTokens(context);
  const command: Command = { type: 'MANAGE_LIQUIDITY_POSITION', source: 'CHAT', baseRevision: 0, choice: choiceOf(view, operation), pool: liquidityPositionPoolOf(view, slippageBps) };
  if (!drawn(command)) return refuse(listed ? 'GUARDIAN_PREPARE_STEP_UNSUPPORTED' : 'GUARDIAN_PREPARE_CATALOG_UNAVAILABLE');
  // A position of these flows is on one network, which the flow itself names; only a shared transfer flow is asked for more.
  return (await deploymentGate({ flow: poolFlow(chain, view.ref.protocol), networks: [] }, reads.engine, false)).enabled ? command : refuse('GUARDIAN_PREPARE_STEP_NOT_ENABLED');
}
/** "WETH/USDC": the pair as its price is read. A pair FloFi has no pool profile for is named in the pool's own order. */
export function pairOf(chain: string, { token0, token1, feeTier }: Tokens & { readonly feeTier: number }): string {
  if (chain === ORCA.chain) return `${ORCA.token0.symbol}/${ORCA.token1.symbol}`;
  try { const { base, quote } = catalogPoolView(chain, token0, token1, feeTier); return `${base}/${quote}`; } catch { return `${token0.symbol}/${token1.symbol}`; }
}

/** COLLECT and EXIT. */
export async function collectOrExit(context: Preparation): Promise<PreparedWorkflowView> {
  const collecting = context.recipe.kind === 'COLLECT', { view: found, proved, observedAt } = await readPosition(context);
  const view = found ?? refuse(proved ? 'GUARDIAN_PREPARE_POSITION_NOT_FOUND' : 'GUARDIAN_PREPARE_POSITION_UNREADABLE');
  const command = await positionCommand(context, view, collecting ? 'COLLECT' : 'EXIT'), pair = pairOf(context.chain, view), { amounts, exact } = feesOf(view);
  const recorded = exact ? [] : ['GUARDIAN_LIMIT_FEES_MAY_BE_MORE' as const], orca = isSolanaPositionProtocol(view.ref.protocol);
  return collecting ? viewOf(context, command, [preparedStep('COLLECT', pair)], { observedAt, limits: [...recorded, COSTS],
    figures: [preparedFigure('FEES', bothWords(view, amounts), exact ? 'EXACT' : 'ESTIMATE')] })
    : viewOf(context, command, [preparedStep(orca ? 'CLOSE' : 'EXIT', pair)], { observedAt, limits: [...recorded, ...orca ? [] : [EMPTY_NFT], COSTS],
      figures: [preparedFigure('RETURNS', bothWords(view, returnsOf(view)), 'ESTIMATE')] });
}

// ── The pool a new position goes to ──────────────────────────────────────────────────────────────────────────────────────────────────────
type OpenPool = { readonly pool: RebalancePool; /** As the engine names them, in the pool's order. */ readonly tokens: readonly [DraftToken, DraftToken];
  /** Null on Orca, whose pool alone says it. */ readonly feeTier: number | null; readonly pair: { readonly base: string; readonly quote: string };
  /** The price now, in quote per base. */ readonly price: string;
  /** The edges of a range as its owner reads them. */ readonly edges: (range: TickRange) => { readonly lower: string; readonly upper: string } };
type PoolPlace = Tokens & { readonly pool: string; readonly feeTier: number | null };
/** Fixed-point text without its last zeros. */
const trimmed = (value: string): string => value.includes('.') ? value.replace(/0+$/, '').replace(/\.$/, '') : value;
const openPool = (context: Preparation, place: PoolPlace): Promise<OpenPool> => context.chain === ORCA.chain ? openWhirlpool(context, place) : openUniswap(context, place);
async function openWhirlpool({ reads, chain }: Preparation, place: PoolPlace): Promise<OpenPool> {
  const registered = ({ symbol, mint, decimals }: typeof ORCA.token0 | typeof ORCA.token1): LiquidityPositionToken => ({ symbol, address: mint, decimals });
  const token0 = registered(ORCA.token0), token1 = registered(ORCA.token1);
  if (place.pool !== ORCA.pool.address || place.token0.address !== token0.address || place.token1.address !== token1.address) return refuse('GUARDIAN_PREPARE_POOL_UNSUPPORTED');
  const now = await reads.pool({ chain, address: ORCA.pool.address });
  return { pool: { protocol: 'ORCA', ...now, tickSpacing: ORCA.pool.tickSpacing, feeTier: ORCA.feeTier, token0, token1, orientation: 'TOKEN1_PER_TOKEN0' },
    tokens: [tokenAt(chain, token0), tokenAt(chain, token1)], feeTier: null, pair: { base: token0.symbol, quote: token1.symbol },
    price: trimmed(orcaPriceFromSqrtPrice(now.sqrtPrice, token0.decimals, token1.decimals)),
    edges: range => { const { lowerPrice, upperPrice } = orcaTickRange(range.tickLower, range.tickUpper, null); return { lower: trimmed(lowerPrice), upper: trimmed(upperPrice) }; } };
}
async function openUniswap(context: Preparation, place: PoolPlace): Promise<OpenPool> {
  const { reads, chain } = context, listed = await listTokens(context), named = (token: LiquidityPositionToken): DraftToken => {
    const symbol = exactCatalogSymbol(chain, token.address, token.decimals);
    if (symbol === null) return refuse(listed ? 'GUARDIAN_PREPARE_POOL_UNSUPPORTED' : 'GUARDIAN_PREPARE_CATALOG_UNAVAILABLE');
    // A Stock Token's balance is scaled by its issuer, so what an exit paid and what a wallet holds cannot be compared unit by unit.
    return resolveNetworkAsset(chain, { address: token.address })?.assetClass === 'STOCK_TOKEN' ? refuse('GUARDIAN_PREPARE_ASSET_UNSUPPORTED') : tokenAt(chain, { ...token, symbol });
  };
  const profiled = (a: DraftToken, b: DraftToken): CatalogPoolView | null => { try { return catalogPoolView(chain, a, b, place.feeTier ?? 0); } catch { return null; } };
  const token0 = named(place.token0), token1 = named(place.token1), view = profiled(token0, token1);
  if (view?.profile.pool.toLowerCase() !== place.pool.toLowerCase() || view.profile.token0.address.toLowerCase() !== token0.address) return refuse('GUARDIAN_PREPARE_POOL_UNSUPPORTED');
  const { profile, orientation, base, quote } = view, now = await reads.pool({ chain, address: profile.pool });
  return { pool: { protocol: 'UNISWAP_V3', ...now, tickSpacing: profile.tickSpacing, feeTier: profile.feeTier, token0, token1, orientation },
    tokens: [token0, token1], feeTier: profile.feeTier, pair: { base, quote }, price: uniswapPriceAtSqrt(now.sqrtPrice, token0.decimals, token1.decimals, orientation),
    edges: range => { const { lowerPrice, upperPrice } = catalogTickRange(view, range.tickLower, range.tickUpper, null); return { lower: lowerPrice, upper: upperPrice }; } };
}
const rangeFigure = (label: 'OLD_RANGE' | 'NEW_RANGE', { edges, pair }: OpenPool, range: TickRange, kind: PreparedFigure['kind']): PreparedFigure =>
  preparedFigure(label, rangeWords({ ...edges(range), ...pair }), kind);
function priceFigure({ price, pair }: OpenPool): PreparedFigure {
  const now = decimalWords(price), unit = pairWords(pair);
  return preparedFigure('PRICE_NOW', { EN: `${now.EN} ${unit.EN}`, PT: `${now.PT} ${unit.PT}` }, 'EXACT');
}
const rangeOf = (read: RangeRead): TickRange => read.ok ? read.range : refuse(read.code);

/** Opening an Orca position also pays the rent of its accounts (about 0.008 SOL, most of it back when it closes) and its fees. Rounded up, to a hundredth of a SOL. */
const ORCA_OPENING = 10_000_000n;
/**
 * What of these amounts can go into the position. SOL pays for its own network: what the wallet needs to open the position and keeps for fees stays out of it, and a wallet
 * without that much SOL could not open one at all. Every other coin goes whole. `exited`: the exit already paid them, so they are in the balance.
 */
async function usable({ reads, chain }: Preparation, { tokens: [first] }: OpenPool, amounts: Pair, exited: boolean): Promise<Pair> {
  if (chain !== ORCA.chain) return amounts;
  const balance = await holds(reads, first) + (exited ? 0n : amounts[0]), reserve = nativeReserveOf('solana') ?? refuse('GUARDIAN_PREPARE_UNAVAILABLE');
  if (balance < ORCA_OPENING) return refuse('GUARDIAN_PREPARE_WALLET_SHORT', { figures: shortOf(first, ORCA_OPENING, balance) });
  const free = freeOf(balance, { keep: 0n, reserve: reserve + ORCA_OPENING, committed: 0n });
  return [free < amounts[0] ? free : amounts[0], amounts[1]];
}
type Reopening = Checked & { readonly plan: RebalancePlan; readonly draft: Draft };
/** Step 2 for these amounts, built by the engine and checked in every part. */
async function reopening(context: Preparation, open: OpenPool, range: TickRange, amounts: Pair, exited: boolean, slippageBps: number): Promise<Reopening> {
  const { reads, chain } = context, { tokens, pool, pair } = open, put = await usable(context, open, amounts, exited);
  if (chain === ORCA.chain && !await reads.rangeOpen(range)) return refuse('GUARDIAN_PREPARE_RANGE_NOT_OPEN');
  const plan = planRebalance(pool, range, put, { slippageBps, feeBps: swapFeeBps(context) }) ?? refuse('GUARDIAN_PREPARE_AMOUNT_TOO_SMALL'), { lower, upper } = open.edges(range);
  const words = preparedStep('OPEN', `${pair.base}/${pair.quote}`, decimalWords(lower), decimalWords(upper), pairWords(pair));
  const draft = rebalanceDraft(tokens, plan, openStep(tokens, plan.maxima, range, open.feeTier, pool.feeTier, slippageBps, words), slippageBps);
  return { plan, draft, ...await check(context, draft) };
}
const holds = async (reads: Preparation['reads'], token: DraftToken): Promise<bigint> => await reads.held(token, isNativeSol(token)) ?? refuse('GUARDIAN_PREPARE_BALANCE_UNREADABLE');

type Rebalance = Extract<GuardianRecipe, { readonly kind: 'REBALANCE' }>;
export async function rebalance(context: Preparation): Promise<PreparedWorkflowView> {
  if (context.target.protocol === 'Meteora DLMM') return refuse('GUARDIAN_PREPARE_POOL_UNSUPPORTED');
  const recipe = recipeOf(context, 'REBALANCE'), { chain, owner, reads, now } = context, { view, proved, observedAt, positionId } = await readPosition(context);
  // Read before step 1 too: an exit that is on its way must not be prepared twice, and without these records there could be no step 2.
  const { records, all } = await reads.records(poolFlow(chain, chain === ORCA.chain ? 'ORCA' : 'UNISWAP_V3')), position: ExitedPosition = { protocol: chain === ORCA.chain ? 'ORCA' : 'UNISWAP_V3', chain, positionId, owner: owner.address };
  const exits = records.flatMap(record => readExit(record, position, now) ?? []);
  if (exits.some(exit => exit.state === 'PENDING')) return refuse('GUARDIAN_PREPARE_EXIT_PENDING');
  if (view?.status === 'OPEN') return stepOne(context, view, recipe, observedAt);
  // The exit of a position that was already empty delivers nothing. The one that counts is the last that paid, unless a later one proved nothing.
  const paid = exits.flatMap(exit => exit.state === 'DELIVERED' && exit.receipt.received.some(amount => amount > 0n) ? [exit.receipt] : []).sort((a, b) => b.at - a.at)[0];
  if (exits.some(exit => exit.state === 'UNPROVEN' && (!paid || exit.since === null || exit.since >= paid.at))) return refuse('GUARDIAN_PREPARE_EXIT_UNPROVEN');
  if (paid) return stepTwo(context, paid, records, recipe);
  // Emptied somewhere else, with something still owed to it: its exit collects that, and its record is a receipt like any other.
  if (view) return stepOne(context, view, recipe, observedAt);
  // An exit that is not among the runs that were read may be among the ones that were not.
  return refuse(!proved ? 'GUARDIAN_PREPARE_POSITION_UNREADABLE' : all ? 'GUARDIAN_PREPARE_EXIT_NOT_FOUND' : 'GUARDIAN_PREPARE_RUNS_UNREADABLE');
}
async function stepOne(context: Preparation, view: LiquidityPositionView, { range: choice, slippageBps }: Rebalance, observedAt: string): Promise<PreparedWorkflowView> {
  const command = await positionCommand(context, view, 'EXIT', slippageBps), open = await openPool(context, { ...view, pool: view.ref.pool }), { pair } = open;
  const old = { tickLower: view.tickLower, tickUpper: view.tickUpper }, range = rangeOf(newRange(open.pool, old, choice)), returns = returnsOf(view), orca = view.ref.protocol === 'ORCA';
  // Nothing of step 2 is offered yet. It is built only to know that it can be.
  await reopening(context, open, range, returns, false, slippageBps);
  return viewOf(context, command, [preparedStep(orca ? 'CLOSE' : 'EXIT', `${pair.base}/${pair.quote}`)], { observedAt, stage: { step: 1, of: 2 },
    limits: ['GUARDIAN_LIMIT_STEP_2_LATER', ...orca ? [] : [EMPTY_NFT], COSTS],
    figures: [priceFigure(open), rangeFigure('OLD_RANGE', open, old, 'EXACT'), rangeFigure('NEW_RANGE', open, range, 'ESTIMATE'),
      preparedFigure('RETURNS', bothWords(view, returns), 'ESTIMATE'), preparedFigure('SLIPPAGE', slippageWords(slippageBps), 'EXACT')] });
}
/**
 * Whether a swap of this wallet, on this network, sold one of the coins of the exit after it, or is on its way: a run of the swap flow, or a step of a workflow run or of a delegated
 * execution that has none. One that cannot be read may be the one that matters. UNKNOWN: none did, and one was asked after it whose result nobody knows.
 */
export async function soldSince({ reads, chain, now }: Preparation, exit: ExitReceipt): Promise<Sale> {
  const since = exit.reviewedAt === null ? null : new Date(exit.reviewedAt), { records, all } = await reads.records(swapFlow(chain), since), sold = records.map(record => soldAfter(record, exit, now));
  if (sold.includes(true)) return true;
  if (!all || sold.includes(null)) return refuse('GUARDIAN_PREPARE_RUNS_UNREADABLE');
  return await reads.soldInRuns({ chain, since, coins: [exit.token0, exit.token1].map(({ address }) => chain === ORCA.chain ? address : address.toLowerCase()) }) || (sold.includes('UNKNOWN') ? 'UNKNOWN' : false);
}
async function stepTwo(context: Preparation, exit: ExitReceipt, records: readonly unknown[], { range: choice, slippageBps }: Rebalance): Promise<PreparedWorkflowView> {
  const { reads, now } = context, { received } = exit, later = records.flatMap(record => reopenedAfter(record, exit, now) ?? []);
  if (later.length) return refuse(later.includes('OPENED') ? 'GUARDIAN_PREPARE_REOPENED' : 'GUARDIAN_PREPARE_REOPEN_PENDING');
  const delivered = preparedFigure('DELIVERED', bothWords(exit, received), 'EXACT'), sold = await soldSince(context, exit);
  if (sold) return refuse(sold === 'UNKNOWN' ? 'GUARDIAN_PREPARE_EXIT_SWAP_UNKNOWN' : 'GUARDIAN_PREPARE_EXIT_SWAPPED', { figures: [delivered] });
  const open = await openPool(context, exit), { tokens } = open, held: Pair = [await holds(reads, tokens[0]), await holds(reads, tokens[1])];
  // The rest of the wallet is no part of a rebalance: if what the exit paid was spent, other money would have to take its place.
  if (held[0] < received[0] || held[1] < received[1]) return refuse('GUARDIAN_PREPARE_EXIT_SPENT', { figures: [delivered, preparedFigure('HELD', bothWords(exit, held), 'EXACT')] });
  const range = rangeOf(newRange(open.pool, exit.range, choice, true)), { plan, draft, composed, command } = await reopening(context, open, range, received, true, slippageBps);
  const { swap, deposit } = plan, moved = (coin: 0 | 1) => !swap ? 0n : swap.sells === coin ? -swap.amountIn : swap.out;
  const left: Pair = [received[0] + moved(0) - deposit[0], received[1] + moved(1) - deposit[1]];
  return viewOf(context, command, draft.steps.map(step => step.words), { observedAt: now.toISOString(), stage: { step: 2, of: 2 },
    limits: [...swap ? ['GUARDIAN_LIMIT_SWAP_AT_SIMULATE' as const] : [], 'GUARDIAN_LIMIT_LEFTOVERS', COSTS],
    figures: [delivered, priceFigure(open), rangeFigure('NEW_RANGE', open, range, 'EXACT'),
      ...swap ? [preparedFigure('SWAPPED', amountWords(swap.amountIn, tokens[swap.sells]), 'EXACT'),
        preparedFigure('BOUGHT', amountWords(swap.out, tokens[swap.sells === 0 ? 1 : 0]), 'ESTIMATE')] : [],
      preparedFigure('DEPOSITED', bothWords(exit, deposit), 'ESTIMATE'), preparedFigure('LEFT', bothWords(exit, left), 'ESTIMATE'),
      preparedFigure('SLIPPAGE', slippageWords(slippageBps), 'EXACT'), ...feeOf(context, composed, draft)] });
}
