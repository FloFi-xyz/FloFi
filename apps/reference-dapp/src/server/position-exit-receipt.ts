// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001 (P03): what the exit of one position delivered to its owner, and whether that owner opened another position in the same pool or sold what it
 * delivered since. Read from the durable record of the flow that ran it, which is the only place an exact amount comes from: never a quote, an estimate or a balance.
 *
 * A record counts only when all of it says so: the run's own format, the owner, the network, the position, the EXIT operation, the reconciled verdict with its evidence, and
 * two exact amounts. The flows answer whoever asks for a run's record by its id, so the owner is compared here and another owner's run is never this one's. Principal and fees
 * together are what came back. A network fee and the rent of a closed account are not part of a position, and are left out.
 *
 * Pure and closed: it loads nothing, and a record it does not recognise is not read in part.
 */
import { collectionOfWorkflow } from '../domain/collected-fees.ts';
import { isSolanaPositionProtocol, type LiquidityPositionProtocol, type LiquidityPositionToken } from '../domain/liquidity-positions.ts';
import type { TickRange } from '../domain/liquidity-rebalance.ts';

/** `chain`: CAIP-2. `positionId`: the Uniswap token id, or the Orca position mint. */
export type ExitedPosition = { readonly protocol: LiquidityPositionProtocol; readonly chain: string; readonly positionId: string; readonly owner: string };
export type ExitReceipt = ExitedPosition & { readonly pool: string; readonly range: TickRange;
  /** Hundredths of a basis point; null where the pool alone says it (Orca). */ readonly feeTier: number | null;
  readonly token0: LiquidityPositionToken; readonly token1: LiquidityPositionToken; /** Base units of each token: principal and fees. */ readonly received: readonly [bigint, bigint];
  /** The block or slot it landed in. */ readonly at: number; /** When it was reviewed, which is before it landed (ISO); null when the record does not say. */ readonly reviewedAt: string | null;
  /** The run that paid it. */ readonly run: string; readonly mocked: boolean };
/** DELIVERED: reconciled, with what it paid. PENDING: sent, and nobody can say yet. UNPROVEN: it ended and what it paid could not be proven. OPEN: nothing left the wallet or the position. */
export type ExitRead = { readonly state: 'DELIVERED'; readonly receipt: ExitReceipt } | { readonly state: 'PENDING' | 'OPEN' }
  | { readonly state: 'UNPROVEN'; /** The block or slot it was reviewed at, which is before it landed; null when it does not say. */ readonly since: number | null };

type Raw = Readonly<Record<string, unknown>>;
const object = (value: unknown): Raw => value && typeof value === 'object' && !Array.isArray(value) ? value as Raw : {};
const amount = (value: unknown): bigint | null => typeof value === 'string' && /^(?:0|[1-9][0-9]{0,77})$/.test(value) ? BigInt(value) : null;
const whole = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value);
const height = (value: unknown): number | null => whole(value) && value > 0 ? value : null;
const instant = (value: unknown): string | null => typeof value === 'string' && !Number.isNaN(Date.parse(value)) ? value : null;
const same = (chain: string, a: unknown, b: string): boolean => typeof a === 'string' && (chain.startsWith('eip155:') ? a.toLowerCase() === b.toLowerCase() : a === b);
function token(value: unknown, address: 'address' | 'mint'): LiquidityPositionToken | null {
  const { symbol, decimals, [address]: at } = object(value), named = typeof symbol === 'string' && symbol.length > 0 && symbol.length <= 40;
  return named && typeof at === 'string' && at.length > 0 && whole(decimals) && decimals >= 0 && decimals <= 36 ? { symbol, address: at, decimals } : null;
}
function rangeOf(value: unknown): TickRange | null {
  const { tickLower, tickUpper } = object(value);
  return whole(tickLower) && whole(tickUpper) && tickLower < tickUpper ? { tickLower, tickUpper } : null;
}
const mocked = (record: Raw): boolean | null => record.provenance === 'MOCKED' ? true : record.provenance === 'PUBLIC_MAINNET' ? false : null;

// ── Where a run is ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** The network of a record's Review: a Uniswap Review names the chain id, an Orca one the CAIP-2 chain. */
const chainOf = (review: Raw): string | null => whole(review.chainId) ? `eip155:${review.chainId}` : typeof review.chain === 'string' ? review.chain : null;
/** The block or slot a run was reviewed at. */
const reviewedAt = (review: Raw): number | null => height(object(review.block).number) ?? height(object(review.pool).slot);
const lastSeen = (record: Raw): Raw => object(Array.isArray(record.observations) ? record.observations.at(-1) : null);
/** Handed to the wallet, or sent, and not settled. A request that was only prepared never left FloFi. */
const SENT: ReadonlySet<unknown> = new Set(['SUBMITTING', 'SUBMISSION_RESULT_UNKNOWN', 'PENDING']);
/** Chain time and this clock agree to far less than this. */
const CLOCKS_S = 600n;
/**
 * Whether a request of this run may still land. One whose nonce another transaction used can only land under another nonce, and no longer once its own on-chain deadline
 * passed: from then on it stops counting, by the same rule the flow itself lets go of a position (`uniswap-position-service.ts`).
 */
function inFlight(record: Raw, now: Date): boolean {
  if (record.verdict !== 'PENDING') return false;
  const { deadline } = object(record.review), late = typeof deadline === 'string' && /^[0-9]{1,15}$/.test(deadline) && BigInt(now.getTime()) / 1_000n > BigInt(deadline) + CLOCKS_S;
  const attempts = (Array.isArray(record.attempts) ? record.attempts : [record.attempt]).map(object);
  return attempts.some(attempt => SENT.has(attempt.state) && !(late && typeof attempt.conflictingTransactionHash === 'string'));
}

// ── An exit ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** The Review each Solana protocol's runs carry; their runs share one format. */
const SOLANA_REVIEW = { ORCA: 'gryloo.orca-liquidity-review.v1', METEORA: 'flofi.meteora-liquidity-review.v1' } as const;
/**
 * What a run says of this owner's exit of this position; null when the run is about anything else. `operation` COLLECT (the Solana protocols): the same of a collection of its fees,
 * whose receipt is what it paid.
 */
export function readExit(value: unknown, position: ExitedPosition, now: Date, operation: 'EXIT' | 'COLLECT' = 'EXIT'): ExitRead | null {
  const record = object(value), uniswap = position.protocol === 'UNISWAP_V3', review = object(record.review), request = object(record.request);
  if (record.format !== (uniswap ? 'flofi.uniswap-position-run.v1' : 'gryloo.orca-liquidity-run.v1') || chainOf(review) !== position.chain) return null;
  if (position.protocol !== 'UNISWAP_V3' && review.format !== SOLANA_REVIEW[position.protocol] || uniswap && operation !== 'EXIT') return null;
  if (!same(position.chain, uniswap ? record.owner : review.owner, position.owner)) return null;
  if ((uniswap ? request.operation : record.operation) !== operation || (uniswap ? request.tokenId : record.positionMint) !== position.positionId) return null;
  if (record.verdict === 'RECONCILED') {
    const receipt = uniswap ? uniswapReceipt(record, review, position) : orcaReceipt(record, review, position);
    return receipt ? { state: 'DELIVERED', receipt } : { state: 'UNPROVEN', since: reviewedAt(review) };
  }
  // A transaction that failed on the network moved nothing but its fee.
  if (record.verdict === 'DIVERGENT' && lastSeen(record).transactionFailed !== true) return { state: 'UNPROVEN', since: reviewedAt(review) };
  return { state: inFlight(record, now) ? 'PENDING' : 'OPEN' };
}
function uniswapReceipt(record: Raw, review: Raw, position: ExitedPosition): ExitReceipt | null {
  const result = object(record.result), evidence = object(record.evidence), pool = object(review.contracts).pool, fee = object(review.pool).fee, range = rangeOf(review.position);
  if (record.error !== null || result.operation !== 'EXIT' || result.tokenId !== position.positionId) return null;
  if (evidence.reconciliation !== 'RECONCILED' || !same(position.chain, evidence.owner, position.owner)) return null;
  const first = token(review.token0, 'address'), second = token(review.token1, 'address'), received = [amount(result.collected0), amount(result.collected1)] as const;
  const at = height(result.blockNumber), test = mocked(record), { id: run } = record;
  if (typeof pool !== 'string' || !whole(fee) || !range || !first || !second || received[0] === null || received[1] === null || at === null || test === null || typeof run !== 'string') return null;
  return { ...position, run, pool, feeTier: fee, range, token0: first, token1: second, received: [received[0], received[1]], at, reviewedAt: instant(review.observedAt), mocked: test };
}
function orcaReceipt(record: Raw, review: Raw, position: ExitedPosition): ExitReceipt | null {
  const seen = lastSeen(record), effects = object(seen.effects), pool = object(review.pool).address, range = rangeOf(review.range);
  if (record.error !== null || seen.verdict !== 'RECONCILED' || seen.transactionFailed !== false || record.evidence === null || record.evidence === undefined) return null;
  const first = token(review.token0, 'mint'), second = token(review.token1, 'mint'), at = height(seen.slot), test = mocked(record), { id: run } = record;
  const [principalA, feesA, principalB, feesB] = [effects.withdrawnPrincipalA, effects.collectedFeesA, effects.withdrawnPrincipalB, effects.collectedFeesB].map(amount);
  if (principalA == null || feesA == null || principalB == null || feesB == null) return null;
  if (typeof pool !== 'string' || !range || !first || !second || at === null || test === null || typeof run !== 'string') return null;
  return { ...position, run, pool, feeTier: null, range, token0: first, token1: second, received: [principalA + feesA, principalB + feesB], at, reviewedAt: instant(review.observedAt), mocked: test };
}

/**
 * Whether a run of the same owner opened a position in the same pool after this exit (OPENED), or was sent and may still open one (PENDING). Then what the exit delivered was
 * already used, or may be, and a second position from it would be made of other money. Null: the run says nothing of the kind.
 */
export function reopenedAfter(value: unknown, exit: ExitReceipt, now: Date): 'OPENED' | 'PENDING' | null {
  const record = object(value), uniswap = exit.protocol === 'UNISWAP_V3', review = object(record.review), pool = uniswap ? object(review.contracts).pool : object(review.pool).address;
  if (record.format !== (uniswap ? 'flofi.uniswap-liquidity-run.v1' : 'gryloo.orca-liquidity-run.v1') || !uniswap && record.operation !== 'OPEN') return null;
  if (chainOf(review) !== exit.chain || !same(exit.chain, uniswap ? record.owner : review.owner, exit.owner) || !same(exit.chain, pool, exit.pool)) return null;
  const settled = record.verdict === 'RECONCILED' || record.verdict === 'DIVERGENT', seen = lastSeen(record);
  if (!settled || seen.transactionFailed === true) return inFlight(record, now) ? 'PENDING' : null;
  // Where it landed, or else what it was reviewed at: a position opened before the exit is made of other money.
  const since = (uniswap ? height(object(record.position).blockNumber) : height(seen.slot)) ?? reviewedAt(review);
  return since !== null && since < exit.at ? null : 'OPENED';
}

export const WRAPPED_SOL = 'So11111111111111111111111111111111111111112', /** How a route names SOL itself; a proven refund of it is of `native`. */ SYSTEM = '11111111111111111111111111111111';
// ── A swap of what it delivered ──────────────────────────────────────────────────────────────────────────────────────────────────────────
const delivered = (exit: ExitReceipt, coin: unknown): boolean => same(exit.chain, coin, exit.token0.address) || same(exit.chain, coin, exit.token1.address);
/** Attempts of an EVM swap that sent nothing, or whose transaction failed. */
const NOTHING_SOLD: ReadonlySet<unknown> = new Set(['REJECTED', 'REVERTED', 'SIGNING', 'ABANDONED', 'REFUSED']);
/** A swap can land until ten minutes after its Review expires (`onchainSwapDeadline`); ten more for the two clocks. */
const LANDS_WITHIN_MS = 1_200_000;
/** Unwrapping has no deadline on chain. A request for it that nobody answered is of another time once it is this much older than the exit. */
const UNWRAP_AGE_MS = 86_400_000;
/** true: it sold one of the coins, or was sent and may. UNKNOWN: its wallet was asked after the exit and nobody can say whether it sent it, now or later. */
export type Sale = boolean | 'UNKNOWN';
/**
 * Whether a run of this network's swap flow sold one of the two coins this exit delivered after it, or may still do so. Then what the exit delivered is not all there any more, and
 * a second step built again would sell the wallet's own money. A swap of other coins, and one that ended before the exit, says nothing of it. Null: not the record of a swap.
 */
export function soldAfter(value: unknown, exit: ExitReceipt, now: Date): Sale | null {
  const record = object(value);
  return isSolanaPositionProtocol(exit.protocol) ? soldOnSolana(record, exit) : soldOnEvm(record, exit, now);
}
/**
 * BUILD-FLOFI-CLAIM-AND-YIELD-AUTOMATION-001: whether a bridge run of this owner took one of the coins a collection paid out of this network since. MOVED: it left, wherever it is now.
 * PENDING: it was sent, or its wallet has it, and nobody can say yet. null: it says nothing of the kind, the coins came back whole (a refund on this network), or nothing ever left. Then,
 * and only then, sending what was collected is not sending it twice.
 * `collection`: the key of this collection. A run made from the workflow of another one carried that one's money, also of the same coin; a run that names none may be of this one, and counts.
 */
export function bridgedAfter(value: unknown, paid: ExitReceipt, now: Date, collection: string): 'MOVED' | 'PENDING' | null {
  const record = object(value), review = object(record.review), intent = object(review.intent), asset = object(intent.inputAsset);
  if (record.format !== 'flofi.universal-bridge-run.v1' || intent.sourceChain !== paid.chain || !same(paid.chain, record.owner, paid.owner)) return null;
  const coin = asset.kind === 'NATIVE' ? WRAPPED_SOL : asset.address;
  if (!delivered(paid, coin) || (collectionOfWorkflow(object(record.workflow)) ?? collection) !== collection) return null;
  const landed = height(object(object(record.source).position).height);
  // One that landed before the collection carried other money.
  return landed !== null && landed < paid.at ? null : bridgeSpent(record, now);
}
/** FloFi sends what a Solana wallet signs, never after its Review ended, and the signed bytes themselves are only good for a minute or two more. A request nobody answered by then never left. */
const UNANSWERED_MS = 600_000;
/**
 * What a bridge run did with the coin it takes. MOVED: it left, or may have for all that can be proven. PENDING: it was sent, or its wallet has it, and nobody can say yet. null: nothing left (it was
 * cancelled, refused, expired or failed on chain), or all of it came back in the same coin on the network it left. Only then may the same money be sent by another run.
 */
export function bridgeSpent(value: unknown, now: Date): 'MOVED' | 'PENDING' | null {
  const record = object(value), review = object(record.review), intent = object(review.intent), chain = String(intent.sourceChain), asset = object(intent.inputAsset), coin = asset.kind === 'NATIVE' ? WRAPPED_SOL : asset.address;
  const deposits = (Array.isArray(record.attempts) ? record.attempts : []).map(object).filter(attempt => attempt.step === 'DEPOSIT'), landed = height(object(object(record.source).position).height);
  const unanswered = (attempt: Raw) => attempt.state === 'PREPARED' && attempt.ecosystem === 'SOLANA' && attempt.transactionHash === null && Date.parse(String(review.expiresAt)) + UNANSWERED_MS < now.getTime();
  if (record.verdict === 'REFUNDED') {
    // Whole and in the same coin, or it is not what was collected: a route can refund less its fee, or in the coin it had changed it into.
    const refund = object(record.refund), units = (value: unknown) => typeof value === 'string' && /^\d{1,39}$/.test(value) ? BigInt(value) : null, back = units(refund.amount), sent = units(intent.amount), native = asset.kind === 'NATIVE' && [WRAPPED_SOL, SYSTEM, 'native'].includes(String(refund.token));
    return refund.chainId === chain && (native || typeof coin === 'string' && same(chain, refund.token, coin)) && back !== null && sent !== null && back >= sent ? null : 'MOVED';
  }
  if (landed !== null || record.verdict === 'RECONCILED' || record.verdict === 'DIVERGENT') return 'MOVED';
  return deposits.some(attempt => !unanswered(attempt) && (SENT.has(attempt.state) || attempt.state === 'PREPARED' || attempt.state === 'CONFIRMED' || attempt.state === 'RECONCILIATION_REQUIRED')) ? 'PENDING' : null;
}
function soldOnEvm(record: Raw, exit: ExitReceipt, now: Date): Sale | null {
  const quote = object(record.quote), { attempts, gasless = [] } = record;
  if (!whole(quote.chainId) || typeof quote.inputToken !== 'string' || !Array.isArray(attempts) || !Array.isArray(gasless)) return null;
  if (`eip155:${quote.chainId}` !== exit.chain || !delivered(exit, quote.inputToken)) return false;
  // A date that is missing compares as neither before nor after, so what depends on it is never let go.
  const unwraps = quote.conversion !== undefined, last = Date.parse(unwraps ? '' : String(quote.expiresAt)) + LANDS_WITHIN_MS, exited = Date.parse(exit.reviewedAt ?? '');
  const sales = [...attempts.map(object).filter(attempt => attempt.step === 'swap'), ...gasless.map(object)].map((attempt): Sale => {
    const { status, blockNumber } = object(attempt.receipt), landed = height(blockNumber), { state } = attempt, asked = Date.parse(String(attempt.createdAt));
    if (!same(exit.chain, attempt.account, exit.owner)) return false;
    if (landed !== null) return status === 1 && landed >= exit.at;
    // The wallet said that it was rejected, and the network that it was executed all the same.
    const executed = state === 'REJECTED' && record.divergence === 'REJECTED_ATTEMPT_EXECUTED';
    if (!executed && NOTHING_SOLD.has(state) || state === 'FAILED' && attempt.final === true || record.divergence === 'NONCE_CONSUMED_BY_DIFFERENT_TRANSACTION') return false;
    // Nobody saw it land. It could only have done so before the exit when its time was over by then.
    const unanswered = typeof attempt.txHash !== 'string' && (state === 'PREPARED' || state === 'UNKNOWN') && record.divergence === undefined;
    if (last < exited || unanswered && unwraps && asked + UNWRAP_AGE_MS <= exited) return false;
    if (!unanswered) return true;
    // Its wallet may have sent it and the answer been lost. One that was never answered (PREPARED) is over with its time when it was asked before the exit, or when FloFi looks for its
    // transaction, by its owner's nonce (`ownerReview`), and has not found it. Nobody looks for any other: asked after the exit it may be the swap of a second step, and time never settles it.
    const before = asked < exited;
    return state === 'PREPARED' && last < now.getTime() && (before || quote.ownerReview !== undefined) ? false : before || 'UNKNOWN';
  });
  return sales.includes(true) || (sales.includes('UNKNOWN') ? 'UNKNOWN' : false);
}
function soldOnSolana(record: Raw, exit: ExitReceipt): boolean | null {
  const review = object(record.review), { state } = object(record.attempt), { mint } = object(review.input);
  if (record.format !== 'gryloo.jupiter-run.v1' || typeof mint !== 'string') return null;
  if (chainOf(review) !== exit.chain || review.owner !== exit.owner || !delivered(exit, mint)) return false;
  // FloFi sends it, so a request that was only prepared never left. One that was sent stays sent until the chain itself says that it did not land.
  const slot = height(lastSeen(record).slot);
  return SENT.has(state) || (state === 'CONFIRMED' || state === 'RECONCILIATION_REQUIRED') && (slot === null || slot >= exit.at);
}
