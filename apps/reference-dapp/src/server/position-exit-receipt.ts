// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001 (P03): what the exit of one position delivered to its owner, and whether that owner opened another position in the same pool since. Read
 * from the durable record of the flow that ran it, which is the only place an exact amount comes from: never a quote, an estimate or a balance.
 *
 * A record counts only when all of it says so: the run's own format, the owner, the network, the position, the EXIT operation, the reconciled verdict with its evidence, and
 * two exact amounts. The flows answer whoever asks for a run's record by its id, so the owner is compared here and another owner's run is never this one's. Principal and fees
 * together are what came back. A network fee and the rent of a closed account are not part of a position, and are left out.
 *
 * Pure and closed: it loads nothing, and a record it does not recognise is not read in part.
 */
import type { LiquidityPositionProtocol, LiquidityPositionToken } from '../domain/liquidity-positions.ts';
import type { TickRange } from '../domain/liquidity-rebalance.ts';

/** `chain`: CAIP-2. `positionId`: the Uniswap token id, or the Orca position mint. */
export type ExitedPosition = { readonly protocol: LiquidityPositionProtocol; readonly chain: string; readonly positionId: string; readonly owner: string };
export type ExitReceipt = ExitedPosition & { readonly pool: string; readonly range: TickRange;
  /** Hundredths of a basis point; null where the pool alone says it (Orca). */ readonly feeTier: number | null;
  readonly token0: LiquidityPositionToken; readonly token1: LiquidityPositionToken; /** Base units of each token: principal and fees. */ readonly received: readonly [bigint, bigint];
  /** The block or slot it landed in. */ readonly at: number; readonly mocked: boolean };
/** DELIVERED: reconciled, with what it paid. PENDING: sent, and nobody can say yet. UNPROVEN: it ended and what it paid could not be proven. OPEN: nothing left the wallet or the position. */
export type ExitRead = { readonly state: 'DELIVERED'; readonly receipt: ExitReceipt } | { readonly state: 'PENDING' | 'OPEN' }
  | { readonly state: 'UNPROVEN'; /** The block or slot it was reviewed at, which is before it landed; null when it does not say. */ readonly since: number | null };

type Raw = Readonly<Record<string, unknown>>;
const object = (value: unknown): Raw => value && typeof value === 'object' && !Array.isArray(value) ? value as Raw : {};
const amount = (value: unknown): bigint | null => typeof value === 'string' && /^(?:0|[1-9][0-9]{0,77})$/.test(value) ? BigInt(value) : null;
const whole = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value);
const height = (value: unknown): number | null => whole(value) && value > 0 ? value : null;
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
/** What a run says of this owner's exit of this position; null when the run is about anything else. */
export function readExit(value: unknown, position: ExitedPosition, now: Date): ExitRead | null {
  const record = object(value), uniswap = position.protocol === 'UNISWAP_V3', review = object(record.review), request = object(record.request);
  if (record.format !== (uniswap ? 'flofi.uniswap-position-run.v1' : 'gryloo.orca-liquidity-run.v1') || chainOf(review) !== position.chain) return null;
  if (!same(position.chain, uniswap ? record.owner : review.owner, position.owner)) return null;
  if ((uniswap ? request.operation : record.operation) !== 'EXIT' || (uniswap ? request.tokenId : record.positionMint) !== position.positionId) return null;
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
  const at = height(result.blockNumber), test = mocked(record);
  if (typeof pool !== 'string' || !whole(fee) || !range || !first || !second || received[0] === null || received[1] === null || at === null || test === null) return null;
  return { ...position, pool, feeTier: fee, range, token0: first, token1: second, received: [received[0], received[1]], at, mocked: test };
}
function orcaReceipt(record: Raw, review: Raw, position: ExitedPosition): ExitReceipt | null {
  const seen = lastSeen(record), effects = object(seen.effects), pool = object(review.pool).address, range = rangeOf(review.range);
  if (record.error !== null || seen.verdict !== 'RECONCILED' || seen.transactionFailed !== false || record.evidence === null || record.evidence === undefined) return null;
  const first = token(review.token0, 'mint'), second = token(review.token1, 'mint'), at = height(seen.slot), test = mocked(record);
  const [principalA, feesA, principalB, feesB] = [effects.withdrawnPrincipalA, effects.collectedFeesA, effects.withdrawnPrincipalB, effects.collectedFeesB].map(amount);
  if (principalA == null || feesA == null || principalB == null || feesB == null) return null;
  if (typeof pool !== 'string' || !range || !first || !second || at === null || test === null) return null;
  return { ...position, pool, feeTier: null, range, token0: first, token1: second, received: [principalA + feesA, principalB + feesB], at, mocked: test };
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
