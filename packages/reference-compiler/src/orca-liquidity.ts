// SPDX-License-Identifier: AGPL-3.0-only
import { ORCA_WHIRLPOOLS_DEVNET_LIQUIDITY as program, orcaLiquidityProfile, type OrcaLiquidityOperation, type OrcaLiquidityProfile, type SolanaLiquidityProfile } from '@defi-workflow-engine/action-registry';
export { ORCA_WHIRLPOOLS_DEVNET_LIQUIDITY, ORCA_WHIRLPOOLS_MAINNET_LIQUIDITY, ORCA_LIQUIDITY_OPERATIONS, ORCA_LIQUIDITY_PROFILES, orcaLiquidityProfile } from '@defi-workflow-engine/action-registry';
export type { OrcaLiquidityOperation, OrcaLiquidityProfile } from '@defi-workflow-engine/action-registry';
import { CONCENTRATED_LIQUIDITY_ACTION, readConcentratedLiquidity, readConcentratedLiquidityManagement, type ConcentratedLiquidityManagement, type SemanticWorkflow, type ArtifactSet, type SimulationBundle,
  type AuthorizationPolicy, type StrategyManifest, type ExecutionPlan } from '@defi-workflow-engine/workflow-contracts';
import { associatedTokenAddress, base58Encode, compileMessageV0, decompileMessageV0, findProgramAddress, fromBase64, parseMessageV0, parseTransaction,
  publicKeyBytes, readU64, serializeMessageV0, serializeSignedTransaction, sha256Hex, solanaAddress, toBase64, u32Bytes, u64Bytes, verifyEd25519,
  type SolanaInstruction } from './solana.js';
import { readSolanaAccounts, rpcContextValue, setComputeUnitLimit, setComputeUnitPrice, solanaSwapArtifactHash, solanaSwapHash, verifySolanaCluster, decodeRpcAccount,
  type RawSolanaAccount, type SignedSolanaTransaction, type SolanaRpc } from './solana-swap.js';
import { decodeWhirlpool, type OrcaPool } from './orca-whirlpool.js';
import { verifySolanaWalletGuard, type SolanaFeeAuthorization, type SolanaWalletGuard } from './solana-wallet-guard.js';

/**
 * BUILD-015: the canonical `asset.liquidity.concentrated` action on Solana Devnet through Orca Whirlpools; BUILD-SOLANA-MAINNET-001: the same
 * engine on Solana mainnet-beta. The workflow's (or the Review's) chain selects the profile — pool, mints, vaults, fee tier, evidence — and an
 * unknown chain fails closed. Program constants (instructions, events, discriminators, tick bounds) are the program's own and equal on both.
 * Gryloo reads and verifies the pool and position, computes liquidity with the program's own integer math, builds every
 * instruction itself, compiles the exact v0 message and simulates it read-only. Nothing here signs or sends.
 *
 * Instruction and account layouts: orca-so/whirlpools programs/whirlpool/src at e5f089bc5c49 (see the action-registry profile).
 * Four operations, each one reviewed transaction:
 *  - OPEN: wrap SOL, open_position_with_token_extensions, increase_liquidity_v2, unwrap. Signers: owner + new position mint.
 *  - DECREASE_PARTIAL: decrease_liquidity_v2 (part of the liquidity) + collect_fees_v2. Signer: owner.
 *  - EXIT: decrease_liquidity_v2 (all remaining) + collect_fees_v2 + close_position_with_token_extensions. Signer: owner.
 *  - COLLECT (BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001): update_fees_and_rewards (only while the position has liquidity) + collect_fees_v2. Signer: owner.
 *    The position, its liquidity and its range are unchanged; only fees move.
 */
/** Program constants, equal on every cluster's deployment (pinned by the registry tests). */
const P = program.programs;
const fail = (code: string): never => { throw new Error(code); };
/** The Orca liquidity profile of a chain; any other chain fails closed. */
export function requireOrcaLiquidityProfile(chain: string): OrcaLiquidityProfile {
  return orcaLiquidityProfile(chain) ?? fail('SOLANA_CLUSTER_UNSUPPORTED');
}
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');
const utf8 = (text: string) => new TextEncoder().encode(text);
const u128 = (data: Uint8Array, at: number): bigint => readU64(data, at) + (readU64(data, at + 8) << 64n);
const i32 = (data: Uint8Array, at: number): number => new DataView(data.buffer, data.byteOffset).getInt32(at, true);
const i32Bytes = (value: number): number[] => { const b = new Uint8Array(4); new DataView(b.buffer).setInt32(0, value, true); return [...b]; };
const u128Bytes = (value: bigint): number[] => { if (value < 0n || value >= 1n << 128n) fail('ORCA_LIQUIDITY_INTEGER_INVALID'); return [...u64Bytes(value & (1n << 64n) - 1n), ...u64Bytes(value >> 64n)]; };
const U64_MAX = (1n << 64n) - 1n;
const disc = (name: keyof typeof program.instructions) => [...Buffer.from(program.instructions[name], 'hex')];

// ---------------------------------------------------------------------------------------------------------------
// Exact Orca integer math (math/tick_math.rs, math/token_math.rs, manager/liquidity_manager.rs).
// ---------------------------------------------------------------------------------------------------------------
const POSITIVE: readonly bigint[] = [79232123823359799118286999567n, 79236085330515764027303304731n, 79244008939048815603706035061n,
  79259858533276714757314932305n, 79291567232598584799939703904n, 79355022692464371645785046466n, 79482085999252804386437311141n,
  79736823300114093921829183326n, 80248749790819932309965073892n, 81282483887344747381513967011n, 83390072131320151908154831281n,
  87770609709833776024991924138n, 97234110755111693312479820773n, 119332217159966728226237229890n, 179736315981702064433883588727n,
  407748233172238350107850275304n, 2098478828474011932436660412517n, 55581415166113811149459800483533n, 38992368544603139932233054999993551n];
const NEGATIVE: readonly bigint[] = [18445821805675392311n, 18444899583751176498n, 18443055278223354162n, 18439367220385604838n,
  18431993317065449817n, 18417254355718160513n, 18387811781193591352n, 18329067761203520168n, 18212142134806087854n, 17980523815641551639n,
  17526086738831147013n, 16651378430235024244n, 15030750278693429944n, 12247334978882834399n, 8131365268884726200n, 3584323654723342297n,
  696457651847595233n, 26294789957452057n, 37481735321082n];
export const ORCA_MIN_SQRT_PRICE = 4295048016n, ORCA_MAX_SQRT_PRICE = 79226673515401279992447579055n;
/** sqrt_price_from_tick_index: Q64.64 sqrt(1.0001^tick), bit-identical to the program. */
export function orcaSqrtPriceAtTick(tick: number): bigint {
  if (!Number.isSafeInteger(tick) || tick < program.minTick || tick > program.maxTick) fail('ORCA_TICK_INVALID');
  if (tick >= 0) {
    let ratio = tick & 1 ? POSITIVE[0]! : 79228162514264337593543950336n;
    for (let bit = 1; bit < 19; bit++) if (tick & (1 << bit)) ratio = ratio * POSITIVE[bit]! >> 96n;
    return ratio >> 32n;
  }
  const abs = -tick;
  let ratio = abs & 1 ? NEGATIVE[0]! : 1n << 64n;
  for (let bit = 1; bit < 19; bit++) if (abs & (1 << bit)) ratio = ratio * NEGATIVE[bit]! >> 64n;
  return ratio;
}
/** The largest tick whose sqrt price is at or below `sqrtPrice` (exact; binary search over the program's own table). */
export function orcaTickAtSqrtPrice(sqrtPrice: bigint): number {
  if (sqrtPrice < ORCA_MIN_SQRT_PRICE || sqrtPrice > ORCA_MAX_SQRT_PRICE) fail('ORCA_PRICE_OUT_OF_RANGE');
  let lo: number = program.minTick, hi: number = program.maxTick;
  while (lo < hi) { const mid = Math.floor((lo + hi + 1) / 2); if (orcaSqrtPriceAtTick(mid) <= sqrtPrice) lo = mid; else hi = mid - 1; }
  return lo;
}
function isqrt(n: bigint): bigint {
  if (n < 0n) fail('ORCA_LIQUIDITY_INTEGER_INVALID');
  if (n < 2n) return n;
  let x = 1n << BigInt(Math.ceil(n.toString(2).length / 2));
  for (;;) { const y = (x + n / x) >> 1n; if (y >= x) return x; x = y; }
}
/** token_math::get_amount_delta_a */
export function orcaAmountDeltaA(sqrtA: bigint, sqrtB: bigint, liquidity: bigint, roundUp: boolean): bigint {
  const [lo, hi] = sqrtA < sqrtB ? [sqrtA, sqrtB] : [sqrtB, sqrtA];
  const numerator = liquidity * (hi - lo) << 64n, denominator = hi * lo;
  if (denominator === 0n) fail('ORCA_LIQUIDITY_INTEGER_INVALID');
  const quotient = numerator / denominator, result = roundUp && numerator % denominator !== 0n ? quotient + 1n : quotient;
  if (result > U64_MAX) fail('ORCA_TOKEN_MAX_EXCEEDED');
  return result;
}
/** token_math::get_amount_delta_b */
export function orcaAmountDeltaB(sqrtA: bigint, sqrtB: bigint, liquidity: bigint, roundUp: boolean): bigint {
  const [lo, hi] = sqrtA < sqrtB ? [sqrtA, sqrtB] : [sqrtB, sqrtA];
  const product = liquidity * (hi - lo), result = (product >> 64n) + (roundUp && (product & U64_MAX) > 0n ? 1n : 0n);
  if (result > U64_MAX) fail('ORCA_TOKEN_MAX_EXCEEDED');
  return result;
}
export type OrcaRangeState = 'BELOW_RANGE' | 'IN_RANGE' | 'ABOVE_RANGE';
/** liquidity_manager::calculate_liquidity_token_deltas: the branch uses the current tick index, the amounts the sqrt price. */
export function orcaLiquidityAmounts(pool: { tickCurrentIndex: number; sqrtPrice: bigint }, tickLower: number, tickUpper: number, liquidity: bigint, roundUp: boolean) {
  const a = orcaSqrtPriceAtTick(tickLower), b = orcaSqrtPriceAtTick(tickUpper);
  const state: OrcaRangeState = pool.tickCurrentIndex < tickLower ? 'BELOW_RANGE' : pool.tickCurrentIndex < tickUpper ? 'IN_RANGE' : 'ABOVE_RANGE';
  if (liquidity === 0n) return { state, amount0: 0n, amount1: 0n };
  if (state === 'BELOW_RANGE') return { state, amount0: orcaAmountDeltaA(a, b, liquidity, roundUp), amount1: 0n };
  if (state === 'IN_RANGE') return { state, amount0: orcaAmountDeltaA(pool.sqrtPrice, b, liquidity, roundUp), amount1: orcaAmountDeltaB(a, pool.sqrtPrice, liquidity, roundUp) };
  return { state, amount0: 0n, amount1: orcaAmountDeltaB(a, b, liquidity, roundUp) };
}
export type OrcaComposition = { state: OrcaRangeState; liquidity: bigint; amount0: bigint; amount1: bigint };
/** The largest liquidity whose rounded-up deposit fits both maxima; never more than either maximum. */
export function orcaLiquidityForMaxima(pool: { tickCurrentIndex: number; sqrtPrice: bigint }, tickLower: number, tickUpper: number,
  max0: bigint, max1: bigint): OrcaComposition {
  if (tickLower >= tickUpper || max0 < 0n || max1 < 0n || max0 > U64_MAX || max1 > U64_MAX) fail('ORCA_LIQUIDITY_INPUT_INVALID');
  const a = orcaSqrtPriceAtTick(tickLower), b = orcaSqrtPriceAtTick(tickUpper), s = pool.sqrtPrice;
  const from0 = (lo: bigint) => max0 * lo * b / ((b - lo) << 64n), from1 = (hi: bigint) => hi === a ? null : (max1 << 64n) / (hi - a);
  const state = orcaLiquidityAmounts(pool, tickLower, tickUpper, 0n, true).state;
  let liquidity = state === 'BELOW_RANGE' ? from0(a) : state === 'ABOVE_RANGE' ? from1(b)! : (() => {
    const l0 = from0(s), l1 = from1(s); return l1 === null || l0 < l1 ? l0 : l1; })();
  if (liquidity >= 1n << 128n) liquidity = (1n << 128n) - 1n;
  for (let i = 0; i < 64 && liquidity > 0n; i++) {
    const amounts = orcaLiquidityAmounts(pool, tickLower, tickUpper, liquidity, true);
    if (amounts.amount0 <= max0 && amounts.amount1 <= max1) return { ...amounts, state, liquidity };
    liquidity -= 1n + liquidity / 1_000_000_000_000n;
  }
  if (liquidity > 0n) fail('ORCA_LIQUIDITY_ROUNDING_UNRESOLVED');
  return { state, liquidity: 0n, amount0: 0n, amount1: 0n };
}

// ---------------------------------------------------------------------------------------------------------------
// Prices and deterministic range alignment.
// ---------------------------------------------------------------------------------------------------------------
const DECIMAL = /^(0|[1-9][0-9]{0,11})(?:\.([0-9]{1,12}))?$/;
/** Human price (token1 per token0, e.g. devUSDC per SOL) to Q64.64 sqrt price of raw units (floor). */
export function orcaSqrtPriceFromPrice(price: string, decimals0: number, decimals1: number): bigint {
  const match = DECIMAL.exec(price);
  if (!match || /^0(\.0*)?$/.test(price)) fail('ORCA_PRICE_INVALID');
  const fraction = match![2] ?? '', numerator = BigInt(match![1]! + fraction), denominator = 10n ** BigInt(fraction.length);
  const scaled = (numerator * 10n ** BigInt(decimals1) << 128n) / (denominator * 10n ** BigInt(decimals0));
  return isqrt(scaled);
}
/** Q64.64 sqrt price to a human price with `places` decimals (floor). */
export function orcaPriceFromSqrtPrice(sqrtPrice: bigint, decimals0: number, decimals1: number, places = 6): string {
  const scaled = (sqrtPrice * sqrtPrice * 10n ** BigInt(decimals0 + places)) / (10n ** BigInt(decimals1) << 128n);
  const text = scaled.toString().padStart(places + 1, '0');
  return `${text.slice(0, -places)}.${text.slice(-places)}`;
}
const alignDown = (tick: number, spacing: number) => Math.floor(tick / spacing) * spacing;
const alignUp = (tick: number, spacing: number) => Math.ceil(tick / spacing) * spacing;
/**
 * Deterministic alignment of a human price range to usable ticks: the lower bound rounds down and the upper bound rounds
 * up to the tick spacing, so the aligned range always contains the requested one. Integer-only; no floating point.
 */
export function orcaAlignPriceRange(lowerPrice: string, upperPrice: string, spacing: number = program.pool.tickSpacing, decimals0: number = program.token0.decimals,
  decimals1: number = program.token1.decimals): { tickLower: number; tickUpper: number } {
  const lo = orcaSqrtPriceFromPrice(lowerPrice, decimals0, decimals1), hi = orcaSqrtPriceFromPrice(upperPrice, decimals0, decimals1);
  if (lo >= hi) fail('ORCA_PRICE_RANGE_INVALID');
  const rawLower = orcaTickAtSqrtPrice(lo), atUpper = orcaTickAtSqrtPrice(hi);
  const rawUpper = orcaSqrtPriceAtTick(atUpper) === hi ? atUpper : atUpper + 1;
  const tickLower = alignDown(rawLower, spacing), tickUpper = alignUp(rawUpper, spacing);
  if (tickLower < alignUp(program.minTick, spacing) || tickUpper > alignDown(program.maxTick, spacing) || tickLower >= tickUpper) fail('ORCA_PRICE_RANGE_INVALID');
  return { tickLower, tickUpper };
}
/** Bounds `bps` below and above the pool price, as human prices (6 decimals, outward-rounded by the alignment). */
export function orcaPriceBandAround(sqrtPrice: bigint, bps: number, decimals0: number = program.token0.decimals, decimals1: number = program.token1.decimals) {
  if (!Number.isSafeInteger(bps) || bps < 1 || bps >= 10_000) fail('ORCA_PRICE_RANGE_INVALID');
  const square = sqrtPrice * sqrtPrice;
  const lower = isqrt(square * BigInt(10_000 - bps) / 10_000n), upper = isqrt(square * BigInt(10_000 + bps) / 10_000n) + 1n;
  return { lowerPrice: orcaPriceFromSqrtPrice(lower, decimals0, decimals1), upperPrice: orcaPriceFromSqrtPrice(upper, decimals0, decimals1) };
}

// ---------------------------------------------------------------------------------------------------------------
// Accounts, instruction codec and events.
// ---------------------------------------------------------------------------------------------------------------
export const orcaPositionAddress = (mint: string) => findProgramAddress([utf8('position'), publicKeyBytes(mint)], P.whirlpool);
export const orcaPositionTokenAccount = (owner: string, mint: string) => associatedTokenAddress(owner, mint, P.token2022, P.associatedToken);
export const orcaTickArrayStart = (tick: number, spacing: number = program.pool.tickSpacing) => Math.floor(tick / (program.tickArraySize * spacing)) * program.tickArraySize * spacing;
export const orcaLiquidityTickArray = (pool: string, tick: number, spacing: number = program.pool.tickSpacing) =>
  findProgramAddress([utf8('tick_array'), publicKeyBytes(pool), utf8(String(orcaTickArrayStart(tick, spacing)))], P.whirlpool);
const ownerAta = (owner: string, mint: string) => associatedTokenAddress(owner, mint, P.token, P.associatedToken);

export type OrcaPosition = { address: string; whirlpool: string; positionMint: string; liquidity: string; tickLowerIndex: number; tickUpperIndex: number;
  feeOwedA: string; feeOwedB: string; rewardOwed: string[] };
/** Position account (state/position.rs, 216 bytes). */
export function decodeOrcaPosition(address: string, data: Uint8Array): OrcaPosition {
  if (data.length !== 216 || hex(data.slice(0, 8)) !== program.positionDiscriminator) fail('ORCA_POSITION_INVALID');
  return { address, whirlpool: base58Encode(data.slice(8, 40)), positionMint: base58Encode(data.slice(40, 72)), liquidity: u128(data, 72).toString(),
    tickLowerIndex: i32(data, 88), tickUpperIndex: i32(data, 92), feeOwedA: readU64(data, 112).toString(), feeOwedB: readU64(data, 136).toString(),
    rewardOwed: [0, 1, 2].map(i => readU64(data, 160 + i * 24).toString()) };
}
/**
 * BUILD-FLOFI-CLAIM-AND-YIELD-AUTOMATION-001: what a position earned since its last checkpoint. The program credits it to `fee_owed` only when the position is touched, so a position nobody touched
 * says it is owed nothing while it earns. These are the program's own integers (manager/tick_manager.rs, position_manager.rs): the growth inside the range, by both edges' ticks and the pool's own.
 */
type OrcaTick = { readonly initialized: boolean; readonly outsideA: bigint; readonly outsideB: bigint };
const DYNAMIC_TICK_ARRAY = '11d8f68ee1c7da38', TICK_BYTES = 113;
/** One tick of an array, of either form the program keeps: 88 fixed entries, or entries of one byte while nobody opened them. */
export function decodeOrcaTick(data: Uint8Array, pool: string, tick: number, tickSpacing: number): OrcaTick {
  const kind = hex(data.slice(0, 8)), start = data.length >= 12 ? i32(data, 8) : NaN, index = (tick - start) / tickSpacing, fixed = kind === program.tickArrayDiscriminator && data.length === 9_988, dynamic = kind === DYNAMIC_TICK_ARRAY && data.length >= 148;
  if (!fixed && !dynamic || !Number.isInteger(index) || index < 0 || index >= 88 || base58Encode(fixed ? data.slice(9_956, 9_988) : data.slice(12, 44)) !== pool) return fail('ORCA_TICK_ARRAY_INVALID');
  const read = (at: number): OrcaTick => data[at] === 0 ? { initialized: false, outsideA: 0n, outsideB: 0n } : data[at] === 1 && at + TICK_BYTES <= data.length ? { initialized: true, outsideA: u128(data, at + 33), outsideB: u128(data, at + 49) } : fail('ORCA_TICK_ARRAY_INVALID');
  if (fixed) return read(12 + index * TICK_BYTES);
  let at = 60;
  for (let i = 0; i < index; i++) { if (data[at] !== 0 && data[at] !== 1) fail('ORCA_TICK_ARRAY_INVALID'); at += data[at] === 1 ? TICK_BYTES : 1; }
  return read(at);
}
const wrap = (value: bigint) => value & (1n << 128n) - 1n;
/** Everything a collection would pay now, `[token A, token B]`: what is recorded and what grew since. All four accounts have to be of one read. */
export function orcaPositionFees(pool: Uint8Array, position: Uint8Array, lower: Uint8Array, upper: Uint8Array, tickSpacing: number): readonly [bigint, bigint] {
  if (pool.length < 261 || position.length !== 216 || hex(position.slice(0, 8)) !== program.positionDiscriminator) return fail('ORCA_POSITION_INVALID');
  const address = base58Encode(position.slice(8, 40)), current = i32(pool, 81), tickLower = i32(position, 88), tickUpper = i32(position, 92), liquidity = u128(position, 72);
  const low = decodeOrcaTick(lower, address, tickLower, tickSpacing), high = decodeOrcaTick(upper, address, tickUpper, tickSpacing);
  const owed = (global: bigint, outsideLow: bigint, outsideHigh: bigint, checkpoint: bigint, recorded: bigint) => {
    const below = !low.initialized ? global : current < tickLower ? global - outsideLow : outsideLow, above = !high.initialized ? 0n : current < tickUpper ? outsideHigh : global - outsideHigh;
    const grown = liquidity * wrap(global - below - above - checkpoint);
    // The program credits nothing when the product does not fit, and so is nothing said to be due.
    return recorded + (grown >> 128n ? 0n : grown >> 64n);
  };
  return [owed(u128(pool, 165), low.outsideA, high.outsideA, u128(position, 96), readU64(position, 112)), owed(u128(pool, 245), low.outsideB, high.outsideB, u128(position, 120), readU64(position, 136))];
}
/** Token-2022 (or SPL) token account base layout; extensions follow byte 165. */
export function decodeToken2022Account(data: Uint8Array): { mint: string; owner: string; amount: bigint; delegate: string | null } {
  if (data.length < 165) fail('ORCA_POSITION_TOKEN_ACCOUNT_INVALID');
  return { mint: base58Encode(data.slice(0, 32)), owner: base58Encode(data.slice(32, 64)), amount: readU64(data, 64),
    delegate: new DataView(data.buffer, data.byteOffset).getUint32(72, true) === 1 ? base58Encode(data.slice(76, 108)) : null };
}
/** Reward emitters initialized on a pool (Whirlpool.reward_infos[i].mint != default). */
export function orcaPoolRewardMints(data: Uint8Array): string[] {
  if (data.length < 269 + 3 * 128) fail('ORCA_POOL_INVALID');
  return [0, 1, 2].map(i => base58Encode(data.slice(269 + i * 128, 301 + i * 128))).filter(mint => mint !== P.system);
}
/**
 * BUILD-SOLANA-MAINNET-001: initialized reward emitters whose emission rate (reward_infos[i].emissions_per_second_x64) is not zero. A slot that
 * emits nothing never grows its global reward growth, so no position can accrue a reward from it; only an emitting slot needs reward modeling.
 */
export function orcaPoolEmittingRewardMints(data: Uint8Array): string[] {
  if (data.length < 269 + 3 * 128) fail('ORCA_POOL_INVALID');
  return [0, 1, 2].filter(i => base58Encode(data.slice(269 + i * 128, 301 + i * 128)) !== P.system && u128(data, 269 + i * 128 + 96) !== 0n)
    .map(i => base58Encode(data.slice(269 + i * 128, 301 + i * 128)));
}
export function encodeOrcaOpenPosition(tickLower: number, tickUpper: number): Uint8Array {
  return Uint8Array.from([...disc('openPositionWithTokenExtensions'), ...i32Bytes(tickLower), ...i32Bytes(tickUpper), 0]);
}
export function decodeOrcaOpenPosition(data: Uint8Array): { tickLower: number; tickUpper: number; withTokenMetadata: boolean } {
  if (data.length !== 17 || hex(data.slice(0, 8)) !== program.instructions.openPositionWithTokenExtensions || data[16]! > 1) fail('ORCA_INSTRUCTION_UNSUPPORTED');
  return { tickLower: i32(data, 8), tickUpper: i32(data, 12), withTokenMetadata: data[16] === 1 };
}
/** increase_liquidity_v2(liquidity u128, token_max_a u64, token_max_b u64, None) / decrease_liquidity_v2(liquidity, token_min_a, token_min_b, None). */
export function encodeOrcaModifyLiquidity(kind: 'increase' | 'decrease', liquidity: bigint, tokenA: bigint, tokenB: bigint): Uint8Array {
  if (tokenA > U64_MAX || tokenB > U64_MAX || tokenA < 0n || tokenB < 0n) fail('ORCA_LIQUIDITY_INTEGER_INVALID');
  return Uint8Array.from([...disc(kind === 'increase' ? 'increaseLiquidityV2' : 'decreaseLiquidityV2'), ...u128Bytes(liquidity), ...u64Bytes(tokenA), ...u64Bytes(tokenB), 0]);
}
export function decodeOrcaModifyLiquidity(data: Uint8Array): { kind: 'increase' | 'decrease'; liquidity: string; tokenA: string; tokenB: string } {
  const d = hex(data.slice(0, 8));
  const kind = d === program.instructions.increaseLiquidityV2 ? 'increase' : d === program.instructions.decreaseLiquidityV2 ? 'decrease' : fail('ORCA_INSTRUCTION_UNSUPPORTED');
  if (data.length !== 41 || data[40] !== 0) fail('ORCA_INSTRUCTION_UNSUPPORTED');
  return { kind, liquidity: u128(data, 8).toString(), tokenA: readU64(data, 24).toString(), tokenB: readU64(data, 32).toString() };
}
export const encodeOrcaCollectFees = () => Uint8Array.from([...disc('collectFeesV2'), 0]);
export const encodeOrcaClosePosition = () => Uint8Array.from(disc('closePositionWithTokenExtensions'));
/** update_fees_and_rewards: no arguments; the data is the 8-byte discriminator only. */
export const encodeOrcaUpdateFeesAndRewards = () => Uint8Array.from(disc('updateFeesAndRewards'));
export type OrcaLiquidityEvent = { kind: 'PositionOpened' | 'LiquidityIncreased' | 'LiquidityDecreased'; whirlpool: string; position: string; tickLower: number;
  tickUpper: number; liquidity: string | null; tokenA: string | null; tokenB: string | null; tokenATransferFee: string | null; tokenBTransferFee: string | null };
/** Anchor events emitted by the Whirlpools program ("Program data: <base64>"). Unrelated data lines are ignored. */
export function parseOrcaLiquidityEvents(logs: readonly string[]): OrcaLiquidityEvent[] {
  return logs.flatMap((line): OrcaLiquidityEvent[] => {
    const match = /^Program data: ([A-Za-z0-9+/]+={0,2})$/.exec(line);
    if (!match) return [];
    const data = Uint8Array.from(Buffer.from(match[1]!, 'base64')), d = hex(data.slice(0, 8));
    const head = () => ({ whirlpool: base58Encode(data.slice(8, 40)), position: base58Encode(data.slice(40, 72)), tickLower: i32(data, 72), tickUpper: i32(data, 76) });
    if (d === program.events.positionOpened && data.length === 80)
      return [{ kind: 'PositionOpened' as const, ...head(), liquidity: null, tokenA: null, tokenB: null, tokenATransferFee: null, tokenBTransferFee: null }];
    if ((d === program.events.liquidityIncreased || d === program.events.liquidityDecreased) && data.length === 128)
      return [{ kind: d === program.events.liquidityIncreased ? 'LiquidityIncreased' as const : 'LiquidityDecreased' as const, ...head(), liquidity: u128(data, 80).toString(),
        tokenA: readU64(data, 96).toString(), tokenB: readU64(data, 104).toString(), tokenATransferFee: readU64(data, 112).toString(), tokenBTransferFee: readU64(data, 120).toString() }];
    return [];
  });
}

const m = (pubkey: string, isWritable: boolean, isSigner = false) => ({ pubkey, isSigner, isWritable });
function createAtaIdempotent(owner: string, account: string, mint: string): SolanaInstruction {
  return { programId: P.associatedToken, data: Uint8Array.of(1), accounts: [m(owner, true, true), m(account, true), m(owner, false), m(mint, false), m(P.system, false), m(P.token, false)] };
}
export type OrcaLiquidityAccounts = { owner: string; ownerTokenA: string; ownerTokenB: string; positionMint: string; position: string; positionTokenAccount: string;
  tickArrayLower: string; tickArrayUpper: string };
export function orcaLiquidityAccounts(owner: string, positionMint: string, tickLower: number, tickUpper: number, profile: OrcaLiquidityProfile): OrcaLiquidityAccounts {
  const POOL = profile.pool;
  return { owner, ownerTokenA: ownerAta(owner, POOL.tokenMintA), ownerTokenB: ownerAta(owner, POOL.tokenMintB), positionMint, position: orcaPositionAddress(positionMint),
    positionTokenAccount: orcaPositionTokenAccount(owner, positionMint), tickArrayLower: orcaLiquidityTickArray(POOL.address, tickLower, POOL.tickSpacing),
    tickArrayUpper: orcaLiquidityTickArray(POOL.address, tickUpper, POOL.tickSpacing) };
}
function modifyLiquidity(a: OrcaLiquidityAccounts, data: Uint8Array, POOL: OrcaLiquidityProfile['pool']): SolanaInstruction {
  return { programId: P.whirlpool, data, accounts: [m(POOL.address, true), m(P.token, false), m(P.token, false), m(P.memo, false), m(a.owner, false, true),
    m(a.position, true), m(a.positionTokenAccount, false), m(POOL.tokenMintA, false), m(POOL.tokenMintB, false), m(a.ownerTokenA, true), m(a.ownerTokenB, true),
    m(POOL.tokenVaultA, true), m(POOL.tokenVaultB, true), m(a.tickArrayLower, true), m(a.tickArrayUpper, true)] };
}
export type OrcaLiquidityPlan = { operation: OrcaLiquidityOperation; liquidityDelta: string; tokenA: string; tokenB: string; wrapLamports: string;
  tickLower: number; tickUpper: number; decrease: boolean; close: boolean;
  /**
   * BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001, COLLECT only: checkpoint the fees accrued since the last modify-liquidity (update_fees_and_rewards) before
   * collect_fees_v2, which pays only the stored fee_owed. Present only as `true`: every plan without it (all OPEN, DECREASE_PARTIAL and EXIT plans,
   * and a COLLECT on a position without liquidity, which the program refuses to update) is byte-identical to before, so persisted Reviews and their
   * commitments still verify. Absent means false everywhere.
   */
  refreshFees?: true };
/** A COLLECT plan moves no liquidity and no principal; a refresh belongs to COLLECT only and is exactly `true` when present. */
function assertOrcaLiquidityPlanShape(plan: OrcaLiquidityPlan): void {
  if (plan.refreshFees !== undefined && (plan.refreshFees !== true || plan.operation !== 'COLLECT')) fail('ORCA_LIQUIDITY_PLAN_MISMATCH');
  if (plan.operation === 'COLLECT' && (plan.decrease || plan.close || plan.liquidityDelta !== '0' || plan.tokenA !== '0' || plan.tokenB !== '0' || plan.wrapLamports !== '0'))
    fail('ORCA_LIQUIDITY_PLAN_MISMATCH');
}
/**
 * Every instruction is Gryloo-built. Signers: the owner and, for OPEN only, the new position mint (account creation only).
 * Token accounts are the owner's own; the temporary wrapped-SOL account is opened and closed in the same transaction.
 */
export function orcaLiquidityInstructions(a: OrcaLiquidityAccounts, plan: OrcaLiquidityPlan, units: number, profile: OrcaLiquidityProfile): SolanaInstruction[] {
  const POOL = profile.pool;
  assertOrcaLiquidityPlanShape(plan);
  const unwrap: SolanaInstruction = { programId: P.token, data: Uint8Array.of(9), accounts: [m(a.ownerTokenA, true), m(a.owner, true), m(a.owner, false, true)] };
  // The reviewed compute-unit price is part of the message, so a wallet has no priority fee to add (P0: Phantom).
  const head = [setComputeUnitLimit(units), ...setComputeUnitPrice(profile.computeUnitPriceMicroLamports), createAtaIdempotent(a.owner, a.ownerTokenA, POOL.tokenMintA)];
  if (plan.operation === 'OPEN') {
    const wrap = BigInt(plan.wrapLamports);
    return [...head,
      ...wrap > 0n ? [{ programId: P.system, data: Uint8Array.from([...u32Bytes(2), ...u64Bytes(wrap)]), accounts: [m(a.owner, true, true), m(a.ownerTokenA, true)] },
        { programId: P.token, data: Uint8Array.of(17), accounts: [m(a.ownerTokenA, true)] }] : [],
      createAtaIdempotent(a.owner, a.ownerTokenB, POOL.tokenMintB),
      { programId: P.whirlpool, data: encodeOrcaOpenPosition(plan.tickLower, plan.tickUpper), accounts: [m(a.owner, true, true), m(a.owner, false), m(a.position, true),
        m(a.positionMint, true, true), m(a.positionTokenAccount, true), m(POOL.address, false), m(P.token2022, false), m(P.system, false), m(P.associatedToken, false),
        m(profile.metadataUpdateAuth, false)] },
      modifyLiquidity(a, encodeOrcaModifyLiquidity('increase', BigInt(plan.liquidityDelta), BigInt(plan.tokenA), BigInt(plan.tokenB)), POOL),
      unwrap];
  }
  return [...head, createAtaIdempotent(a.owner, a.ownerTokenB, POOL.tokenMintB),
    ...plan.decrease ? [modifyLiquidity(a, encodeOrcaModifyLiquidity('decrease', BigInt(plan.liquidityDelta), BigInt(plan.tokenA), BigInt(plan.tokenB)), POOL)] : [],
    // COLLECT: credit the fees accrued since the last checkpoint, so collect_fees_v2 pays everything the position earned (programs/whirlpool UpdateFeesAndRewards).
    ...plan.refreshFees === true ? [{ programId: P.whirlpool, data: encodeOrcaUpdateFeesAndRewards(), accounts: [m(POOL.address, true), m(a.position, true),
      m(a.tickArrayLower, false), m(a.tickArrayUpper, false)] }] : [],
    { programId: P.whirlpool, data: encodeOrcaCollectFees(), accounts: [m(POOL.address, false), m(a.owner, false, true), m(a.position, true), m(a.positionTokenAccount, false),
      m(POOL.tokenMintA, false), m(POOL.tokenMintB, false), m(a.ownerTokenA, true), m(POOL.tokenVaultA, true), m(a.ownerTokenB, true), m(POOL.tokenVaultB, true),
      m(P.token, false), m(P.token, false), m(P.memo, false)] },
    ...plan.close ? [{ programId: P.whirlpool, data: encodeOrcaClosePosition(), accounts: [m(a.owner, false, true), m(a.owner, true), m(a.position, true),
      m(a.positionMint, true), m(a.positionTokenAccount, true), m(P.token2022, false)] }] : [],
    unwrap];
}
/** Programs a reviewed liquidity transaction may invoke at the top level. */
export const ORCA_LIQUIDITY_TOP_LEVEL_PROGRAMS: readonly string[] = Object.freeze([P.computeBudget, P.associatedToken, P.system, P.token, P.whirlpool]);
/** Programs the Whirlpools/ATA instructions may invoke internally. */
export const ORCA_LIQUIDITY_INNER_PROGRAMS: readonly string[] = Object.freeze([P.token, P.token2022, P.system, P.associatedToken]);

/** The compiled bytes must resolve to exactly the planned instructions, with exactly the planned signers. */
export function assertLiquidityMessageRoundTrip(bytes: Uint8Array, instructions: SolanaInstruction[], signers: readonly string[]): void {
  const message = parseMessageV0(bytes);
  if (message.header[0] !== signers.length || message.header[1] !== 0 || message.lookups.length !== 0 ||
      signers.some((s, i) => message.staticKeys[i] !== s)) fail('ORCA_LIQUIDITY_MESSAGE_ROUND_TRIP_MISMATCH');
  const writable = new Set([signers[0]!, ...instructions.flatMap(i => i.accounts.filter(a => a.isWritable).map(a => a.pubkey))]);
  const normalize = (list: SolanaInstruction[]) => JSON.stringify(list.map(i => ({ programId: i.programId, data: toBase64(i.data),
    accounts: i.accounts.map(a => [a.pubkey, signers.includes(a.pubkey), writable.has(a.pubkey)]) })));
  const decoded = decompileMessageV0(message, {});
  if (decoded.some(i => i.accounts.some(a => a.isSigner !== signers.includes(a.pubkey) || a.isWritable !== writable.has(a.pubkey))) ||
      normalize(decoded) !== normalize(instructions)) fail('ORCA_LIQUIDITY_MESSAGE_ROUND_TRIP_MISMATCH');
}

// ---------------------------------------------------------------------------------------------------------------
// Intent, chain reads, simulation and Review.
// ---------------------------------------------------------------------------------------------------------------
export type OrcaLiquidityIntent = { nodeId: string; owner: string; amount0Max: string; amount1Max: string; amount0Min: string; amount1Min: string;
  tickLower: number; tickUpper: number; slippageBps: number; feeTier: number };
/** Read the canonical action and resolve it against the exact Orca liquidity profile of its chain (defense in depth; the linter checks the same). */
export function orcaLiquidityIntent(workflow: SemanticWorkflow, owner: string): OrcaLiquidityIntent { return liquidityIntent(workflow, owner).intent; }
/** The intent with the profile its chain selects. */
export function orcaLiquidityIntentProfile(workflow: SemanticWorkflow, owner: string): { intent: OrcaLiquidityIntent; profile: OrcaLiquidityProfile } {
  return liquidityIntent(workflow, owner);
}
function liquidityIntent(workflow: SemanticWorkflow, owner: string): { intent: OrcaLiquidityIntent; profile: OrcaLiquidityProfile; management: ConcentratedLiquidityManagement | null } {
  const nodes = workflow.nodes.filter(n => n.actionType === CONCENTRATED_LIQUIDITY_ACTION);
  if (nodes.length !== 1 || workflow.nodes.some(n => n !== nodes[0] && !n.actionType.startsWith('mock-'))) fail('SOLANA_LIQUIDITY_ISOLATED_ONLY');
  let f: ReturnType<typeof readConcentratedLiquidity>, management: ConcentratedLiquidityManagement | null;
  // BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: a position-management node is the position's own node plus its management marker. The marker stays out of
  // the intent (whose bytes earlier Reviews bind); it is bound through the semantic workflow hash and checked against the request below.
  try { const read = readConcentratedLiquidityManagement(nodes[0]!); management = read.management; f = readConcentratedLiquidity(read.node); }
  catch { return fail('SOLANA_LIQUIDITY_DECLARATION_INVALID'); }
  const profile = requireOrcaLiquidityProfile(f.chain), POOL = profile.pool;
  if (f.token0.address !== profile.token0.mint || f.token1.address !== profile.token1.mint || f.token0.decimals !== profile.token0.decimals ||
      f.token1.decimals !== profile.token1.decimals) fail('SOLANA_MINT_UNSUPPORTED');
  if (f.protocols.join() !== profile.protocol) fail('SOLANA_LIQUIDITY_PROVIDER_UNSUPPORTED');
  if (f.feeTier !== profile.feeTier) fail('SOLANA_LIQUIDITY_POOL_UNSUPPORTED');
  if (f.tickLower % POOL.tickSpacing !== 0 || f.tickUpper % POOL.tickSpacing !== 0 || f.tickLower < profile.minTick || f.tickUpper > profile.maxTick) fail('SOLANA_LIQUIDITY_RANGE_INVALID');
  if (f.slippageBps === null || f.slippageBps < 1 || f.slippageBps > profile.maximumSlippageBps) fail('SOLANA_SLIPPAGE_OUT_OF_RANGE');
  if (BigInt(f.amount0Max) > BigInt(profile.token0.maximumAmount) || BigInt(f.amount1Max) > BigInt(profile.token1.maximumAmount)) fail('AMOUNT_OUT_OF_RANGE');
  if (f.recipient !== null) fail('SOLANA_LIQUIDITY_DECLARATION_INVALID');
  return { profile, management, intent: { nodeId: nodes[0]!.nodeId, owner: solanaAddress(owner), amount0Max: f.amount0Max, amount1Max: f.amount1Max, amount0Min: f.amount0Min,
    amount1Min: f.amount1Min, tickLower: f.tickLower, tickUpper: f.tickUpper, slippageBps: f.slippageBps!, feeTier: f.feeTier } };
}
export type OrcaLiquidityPool = OrcaPool & { rewardMints: string[] };
/**
 * The profile's verified pool with its fee tier and no emitting reward slot (reward accrual is out of scope; a slot whose emission rate is zero
 * can never accrue, BUILD-SOLANA-MAINNET-001).
 */
export async function readOrcaLiquidityPool(rpc: SolanaRpc, profile: OrcaLiquidityProfile): Promise<OrcaLiquidityPool> {
  const POOL = profile.pool;
  const { slot, accounts } = await readSolanaAccounts(rpc, [POOL.address]);
  const account = accounts[0];
  if (!account || account.owner !== P.whirlpool) fail('ORCA_POOL_MISMATCH');
  const pool = decodeWhirlpool(POOL.address, account!.data, slot);
  if (pool.whirlpoolsConfig !== profile.whirlpoolsConfig || pool.tokenMintA !== POOL.tokenMintA || pool.tokenMintB !== POOL.tokenMintB ||
      pool.tokenVaultA !== POOL.tokenVaultA || pool.tokenVaultB !== POOL.tokenVaultB || pool.tickSpacing !== POOL.tickSpacing || pool.feeRate !== profile.feeTier) fail('ORCA_POOL_MISMATCH');
  if (BigInt(pool.sqrtPrice) === 0n) fail('ORCA_POOL_NO_LIQUIDITY');
  const rewardMints = orcaPoolRewardMints(account!.data);
  if (orcaPoolEmittingRewardMints(account!.data).length) fail('ORCA_POOL_REWARDS_UNSUPPORTED');
  return { ...pool, rewardMints };
}
export type OrcaPositionState = { position: OrcaPosition; tokenAccount: { address: string; owner: string; amount: string; delegate: string | null } };
/** The position must be a Whirlpools position on the verified pool whose single position token the owner holds (the position authority). */
export function verifyOrcaPosition(owner: string, mint: string, positionAccount: RawSolanaAccount, tokenAccount: RawSolanaAccount, profile: OrcaLiquidityProfile): OrcaPositionState {
  if (!positionAccount) fail('ORCA_POSITION_NOT_FOUND');
  if (positionAccount!.owner !== P.whirlpool) fail('ORCA_POSITION_INVALID');
  const position = decodeOrcaPosition(orcaPositionAddress(mint), positionAccount!.data);
  if (position.whirlpool !== profile.pool.address || position.positionMint !== mint) fail('ORCA_POSITION_POOL_MISMATCH');
  if (!tokenAccount || tokenAccount.owner !== P.token2022) fail('ORCA_POSITION_AUTHORITY_MISMATCH');
  const token = decodeToken2022Account(tokenAccount!.data);
  if (token.mint !== mint || token.owner !== owner || token.amount !== 1n || token.delegate !== null) fail('ORCA_POSITION_AUTHORITY_MISMATCH');
  return { position, tokenAccount: { address: orcaPositionTokenAccount(owner, mint), owner: token.owner, amount: token.amount.toString(), delegate: token.delegate } };
}

export type OrcaLiquidityRequest = { operation: OrcaLiquidityOperation; positionMint: string; partBps?: number };
export type OrcaLiquidityBalances = { slot: number; ownerLamports: string; tokenA: string | null; tokenB: string | null; position: OrcaPosition | null;
  positionLamports: string; positionMintLamports: string; positionTokenLamports: string; vaultA: string; vaultB: string;
  /** Lamports of the owner's token B account: the rent an account created by the transaction really took. Absent in records of before. */ tokenBLamports?: string };
export type OrcaLiquiditySimulation = { slot: number; unitsConsumed: number; logs: string[]; events: OrcaLiquidityEvent[]; pre: OrcaLiquidityBalances; post: OrcaLiquidityBalances;
  /** Owner economic deltas: positive values leave the owner. SOL is measured on lamports net of fee and rent. */
  depositedA: string; depositedB: string; withdrawnPrincipalA: string; withdrawnPrincipalB: string; collectedFeesA: string; collectedFeesB: string;
  rentPaidLamports: string; rentRefundedLamports: string; feeLamports: string; createdAccounts: string[]; closedAccounts: string[];
  residualTokenA: string; residualTokenB: string };
export type OrcaLiquidityArtifacts = { artifactSet: ArtifactSet; simulation: SimulationBundle; policy: AuthorizationPolicy; manifest: StrategyManifest; plan: ExecutionPlan };
export type OrcaLiquidityReview = OrcaLiquidityArtifacts & {
  format: 'gryloo.orca-liquidity-review.v1'; operation: OrcaLiquidityOperation; provider: 'Orca Whirlpools'; workflow: SemanticWorkflow; nodeId: string;
  chain: string; cluster: 'devnet' | 'mainnet-beta'; genesisHash: string; owner: string; program: string; whirlpoolsConfig: string;
  token0: { symbol: string; mint: string; decimals: number }; token1: { symbol: string; mint: string; decimals: number };
  intent: OrcaLiquidityIntent; partBps: number | null;
  pool: { address: string; tickSpacing: number; feeRate: number; liquidity: string; sqrtPrice: string; tickCurrentIndex: number; slot: number; price: string };
  range: { tickLower: number; tickUpper: number; lowerPrice: string; upperPrice: string; state: OrcaRangeState };
  /** Planned liquidity delta and token bounds as encoded in the instruction (maxima for OPEN, minima for withdrawals). */
  operationPlan: OrcaLiquidityPlan; expected: { liquidity: string; amountA: string; amountB: string; positionLiquidityAfter: string };
  accounts: OrcaLiquidityAccounts & { tokenProgramPosition: string; vaultA: string; vaultB: string; mayBeCreated: string[] };
  signers: string[]; programs: string[]; instructionSummary: { programId: string; name: string; args: unknown }[];
  blockhash: string; lastValidBlockHeight: number; computeUnitLimit: number; estimatedFeeLamports: string; estimatedRentLamports: string;
  /**
   * KAN-163: the most network fee this Review authorizes, the reviewed price at the profile's compute limit, which the first simulation proved the wallet can
   * pay. A wallet may set its own fee up to it. Absent on Reviews made before it, whose fee is exactly the reviewed one.
   */
  maximumFeeLamports?: string;
  ownerBalances: { lamports: string; tokenA: string | null; tokenB: string | null };
  message: string; messageHash: string; unsignedTransaction: string; simulationResult: OrcaLiquiditySimulation; observedAt: string; expiresAt: string; commitment: string;
};

/** The rent of a token account before the network lowered it; only a record written without `tokenBLamports` is read with it. */
const TOKEN_ACCOUNT_RENT = 2_039_280n;
function tokenAmount(a: RawSolanaAccount, owner: string, mint: string): string | null {
  if (!a || a.lamports === 0n && a.data.length === 0) return null;
  const t = decodeToken2022Account(a.data);
  if (a.owner !== P.token || a.data.length !== 165 || t.owner !== owner || t.mint !== mint) fail('SOLANA_TOKEN_ACCOUNT_MISMATCH');
  return t.amount.toString();
}
function vaultAmount(a: RawSolanaAccount, mint: string, pool: string): string {
  if (!a || a.owner !== P.token) fail('ORCA_POOL_MISMATCH');
  const t = decodeToken2022Account(a!.data);
  if (t.mint !== mint || t.owner !== pool) fail('ORCA_POOL_MISMATCH');
  return t.amount.toString();
}
/** Balances of every account the reviewed transaction may touch, in one read (or one simulation post-state). */
const balanceKeys = (a: OrcaLiquidityAccounts, POOL: OrcaLiquidityProfile['pool']) => [a.owner, a.ownerTokenA, a.ownerTokenB, a.position, a.positionMint, a.positionTokenAccount,
  POOL.tokenVaultA, POOL.tokenVaultB];
function readBalances(slot: number, a: OrcaLiquidityAccounts, accounts: RawSolanaAccount[], POOL: OrcaLiquidityProfile['pool']): OrcaLiquidityBalances {
  const [owner, tokenA, tokenB, position, mint, positionToken, vaultA, vaultB] = accounts;
  const live = (x: RawSolanaAccount | undefined) => x && !(x.lamports === 0n && x.data.length === 0) ? x : null;
  return { slot, ownerLamports: (owner?.lamports ?? 0n).toString(), tokenA: tokenAmount(tokenA ?? null, a.owner, POOL.tokenMintA), tokenB: tokenAmount(tokenB ?? null, a.owner, POOL.tokenMintB),
    position: live(position) && position!.owner === P.whirlpool ? decodeOrcaPosition(a.position, position!.data) : null,
    positionLamports: (live(position)?.lamports ?? 0n).toString(), positionMintLamports: (live(mint)?.lamports ?? 0n).toString(),
    positionTokenLamports: (live(positionToken)?.lamports ?? 0n).toString(), tokenBLamports: (live(tokenB)?.lamports ?? 0n).toString(), vaultA: vaultAmount(vaultA ?? null, POOL.tokenMintA, POOL.address),
    vaultB: vaultAmount(vaultB ?? null, POOL.tokenMintB, POOL.address) };
}
/** Read-only simulateTransaction of the exact unsigned multi-signer message; nothing is signed. */
async function simulateMessage(rpc: SolanaRpc, message: Uint8Array, signers: number, addresses: string[]) {
  const tx = toBase64(serializeSignedTransaction(new Array<null>(signers).fill(null), message));
  const value = rpcContextValue(await rpc('simulateTransaction', [tx, { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: false, commitment: 'confirmed',
    accounts: { encoding: 'base64', addresses } }]));
  const allLogs = Array.isArray(value.logs) ? (value.logs as unknown[]).filter((l): l is string => typeof l === 'string') : [];
  const logs = allLogs.slice(-60).map(l => l.slice(0, 300));
  if (value.err !== null) throw new Error('ORCA_LIQUIDITY_SIMULATION_FAILED', { cause: { err: value.err, logs } });
  if (!Number.isSafeInteger(value.unitsConsumed) || (value.unitsConsumed as number) <= 0 || !Array.isArray(value.accounts) || value.accounts.length !== addresses.length)
    fail('ORCA_LIQUIDITY_SIMULATION_INVALID');
  return { unitsConsumed: value.unitsConsumed as number, logs, allLogs: allLogs.slice(-300), accounts: (value.accounts as unknown[]).map(decodeRpcAccount) };
}
/** Base fee per signature plus the reviewed priority fee, charged on the requested compute-unit limit (rounded up, as the runtime does). */
export const orcaLiquidityFee = (signers: number, units = 0, microLamports = '0') =>
  (BigInt(program.baseFeeLamports) * BigInt(signers) + (BigInt(units) * BigInt(microLamports) + 999_999n) / 1_000_000n).toString();
/** The fee ceiling of a Review as the wallet guard takes it, or null when it authorizes only its exact bytes (older Reviews). One rule for both Solana engines. */
export const orcaLiquidityFeeAuthorization = (review: { readonly format?: string; readonly maximumFeeLamports?: string }): SolanaFeeAuthorization | null =>
  review.maximumFeeLamports === undefined ? null : { maximumFeeLamports: review.maximumFeeLamports, baseFeeLamports: program.baseFeeLamports };
const maximumFeeOf = (signers: number, profile: OrcaLiquidityProfile) => orcaLiquidityFee(signers, profile.maximumComputeUnits, profile.computeUnitPriceMicroLamports);
const NAMES: Record<string, string> = { [program.instructions.openPositionWithTokenExtensions]: 'open_position_with_token_extensions',
  [program.instructions.increaseLiquidityV2]: 'increase_liquidity_v2', [program.instructions.decreaseLiquidityV2]: 'decrease_liquidity_v2',
  [program.instructions.collectFeesV2]: 'collect_fees_v2', [program.instructions.closePositionWithTokenExtensions]: 'close_position_with_token_extensions',
  [program.instructions.updateFeesAndRewards]: 'update_fees_and_rewards' };
/** Human-readable decoding of every reviewed instruction; unknown instructions fail closed. */
export function summarizeOrcaLiquidityInstructions(instructions: SolanaInstruction[]): { programId: string; name: string; args: unknown }[] {
  return instructions.map(ix => {
    if (ix.programId === P.computeBudget && ix.data[0] === 2 && ix.data.length === 5) return { programId: ix.programId, name: 'set_compute_unit_limit', args: { units: new DataView(ix.data.buffer, ix.data.byteOffset).getUint32(1, true) } };
    if (ix.programId === P.computeBudget && ix.data[0] === 3 && ix.data.length === 9) return { programId: ix.programId, name: 'set_compute_unit_price', args: { microLamports: readU64(ix.data, 1).toString() } };
    if (ix.programId === P.associatedToken && ix.data.length === 1 && ix.data[0] === 1) return { programId: ix.programId, name: 'create_idempotent', args: { account: ix.accounts[1]?.pubkey, mint: ix.accounts[3]?.pubkey } };
    if (ix.programId === P.system && ix.data.length === 12 && ix.data[0] === 2) return { programId: ix.programId, name: 'transfer', args: { to: ix.accounts[1]?.pubkey, lamports: readU64(ix.data, 4).toString() } };
    if (ix.programId === P.token && ix.data.length === 1 && ix.data[0] === 17) return { programId: ix.programId, name: 'sync_native', args: { account: ix.accounts[0]?.pubkey } };
    if (ix.programId === P.token && ix.data.length === 1 && ix.data[0] === 9) return { programId: ix.programId, name: 'close_account', args: { account: ix.accounts[0]?.pubkey, destination: ix.accounts[1]?.pubkey } };
    if (ix.programId === P.whirlpool) {
      const name = NAMES[hex(ix.data.slice(0, 8))] ?? fail('ORCA_INSTRUCTION_UNSUPPORTED');
      const args = name === 'open_position_with_token_extensions' ? decodeOrcaOpenPosition(ix.data) : name.endsWith('liquidity_v2') ? decodeOrcaModifyLiquidity(ix.data)
        : name === 'collect_fees_v2' ? (ix.data.length === 9 && ix.data[8] === 0 ? {} : fail('ORCA_INSTRUCTION_UNSUPPORTED'))
        // close_position_with_token_extensions and update_fees_and_rewards take no arguments: exactly the 8-byte discriminator.
        : (ix.data.length === 8 ? {} : fail('ORCA_INSTRUCTION_UNSUPPORTED'));
      return { programId: ix.programId, name, args };
    }
    return fail('ORCA_LIQUIDITY_UNEXPECTED_PROGRAM');
  });
}

const slipUp = (v: bigint, bps: number) => (v * BigInt(10_000 + bps) + 9_999n) / 10_000n;
const slipDown = (v: bigint, bps: number) => v * BigInt(10_000 - bps) / 10_000n;
const min = (a: bigint, b: bigint) => a < b ? a : b;

/**
 * Read-only: verify cluster, pool, tick arrays, owner accounts and (for withdrawals and COLLECT) the owner's position; plan the
 * operation with the program's own math; compile and simulate the exact message; build the frozen v1 artifact chain.
 * `positionMint` is the client-generated public key for OPEN (its secret never reaches the server) and the existing
 * position mint otherwise.
 */
export async function simulateOrcaLiquidity(workflow: SemanticWorkflow, ownerInput: string, request: OrcaLiquidityRequest, rpc: SolanaRpc,
  now = Date.now()): Promise<OrcaLiquidityReview> {
  const { intent, profile, management } = liquidityIntent(workflow, ownerInput), owner = intent.owner, operation = request.operation, POOL = profile.pool;
  if (!['OPEN', 'DECREASE_PARTIAL', 'EXIT', 'COLLECT'].includes(operation)) fail('ORCA_LIQUIDITY_OPERATION_INVALID');
  // A workflow that manages a position is never an OPEN, and its request is exactly the operation its canonical node names (EXIT always closes).
  if (management) {
    if (operation === 'OPEN') fail('ORCA_LIQUIDITY_WORKFLOW_MANAGES_POSITION');
    const named = management.operation === 'COLLECT' ? 'COLLECT' : management.operation === 'DECREASE' ? 'DECREASE_PARTIAL' : management.close ? 'EXIT' : null;
    if (named !== operation || management.positionId !== request.positionMint || (operation === 'DECREASE_PARTIAL' && management.partBps !== request.partBps))
      fail('ORCA_POSITION_REQUEST_MISMATCH');
  }
  const positionMint = solanaAddress(request.positionMint);
  if (positionMint === owner || ([P.whirlpool, P.system, POOL.address, POOL.tokenMintA, POOL.tokenMintB] as string[]).includes(positionMint)) fail('ORCA_POSITION_MINT_INVALID');
  const partBps = operation === 'DECREASE_PARTIAL' ? request.partBps ?? fail('ORCA_LIQUIDITY_PART_INVALID') : null;
  if (partBps !== null && (!Number.isSafeInteger(partBps) || partBps < 1 || partBps > 9_999)) fail('ORCA_LIQUIDITY_PART_INVALID');
  // A collect removes no liquidity: a portion is never part of it, so a request that carries one is refused rather than ignored.
  if (operation === 'COLLECT' && request.partBps !== undefined && request.partBps !== null) fail('ORCA_LIQUIDITY_PART_INVALID');
  await verifySolanaCluster(rpc, profile.genesisHash);
  const observedAt = new Date(now).toISOString();
  const pool = await readOrcaLiquidityPool(rpc, profile);
  const accounts = orcaLiquidityAccounts(owner, positionMint, intent.tickLower, intent.tickUpper, profile);
  const { slot, accounts: read } = await readSolanaAccounts(rpc, [...balanceKeys(accounts, POOL), accounts.tickArrayLower, accounts.tickArrayUpper]);
  // Tick arrays must already be initialized by the program; initializing new arrays is out of scope.
  if ([read[8], read[9]].some(t => !t || t.owner !== P.whirlpool)) fail('ORCA_TICK_ARRAY_UNINITIALIZED');
  // Fixed-size tick arrays only: dynamic arrays move tick rent between the position and the array, which reconciliation does not model.
  if ([read[8], read[9]].some(t => hex(t!.data.slice(0, 8)) !== profile.tickArrayDiscriminator)) fail('ORCA_TICK_ARRAY_DYNAMIC_UNSUPPORTED');
  const pre = readBalances(slot, accounts, read.slice(0, 8), POOL);
  if (pre.tokenA !== null) fail('ORCA_LIQUIDITY_WRAPPED_SOL_ACCOUNT_PRESENT');
  const sqrtPrice = BigInt(pool.sqrtPrice), poolState = { tickCurrentIndex: pool.tickCurrentIndex, sqrtPrice };
  let plan: OrcaLiquidityPlan, expected: OrcaLiquidityReview['expected'];
  if (operation === 'OPEN') {
    if (read[3] || read[4] || read[5]) fail('ORCA_POSITION_MINT_IN_USE');
    const composition = orcaLiquidityForMaxima(poolState, intent.tickLower, intent.tickUpper, BigInt(intent.amount0Max), BigInt(intent.amount1Max));
    if (composition.liquidity === 0n || composition.amount0 === 0n && composition.amount1 === 0n) fail('ORCA_LIQUIDITY_ZERO');
    if (composition.amount0 < BigInt(intent.amount0Min) || composition.amount1 < BigInt(intent.amount1Min)) fail('ORCA_LIQUIDITY_BELOW_MINIMUM');
    // Fixed liquidity; the token maxima bound adverse price movement and never exceed the authored maxima.
    const maxA = min(BigInt(intent.amount0Max), slipUp(composition.amount0, intent.slippageBps)), maxB = min(BigInt(intent.amount1Max), slipUp(composition.amount1, intent.slippageBps));
    if (BigInt(pre.tokenB ?? '0') < maxB) fail(`ORCA_LIQUIDITY_INSUFFICIENT_${profile.token1.symbol.toUpperCase()}`);
    plan = { operation, liquidityDelta: composition.liquidity.toString(), tokenA: maxA.toString(), tokenB: maxB.toString(), wrapLamports: maxA.toString(),
      tickLower: intent.tickLower, tickUpper: intent.tickUpper, decrease: false, close: false };
    expected = { liquidity: composition.liquidity.toString(), amountA: composition.amount0.toString(), amountB: composition.amount1.toString(), positionLiquidityAfter: composition.liquidity.toString() };
  } else {
    const state = verifyOrcaPosition(owner, positionMint, read[3] ?? null, read[5] ?? null, profile);
    if (state.position.tickLowerIndex !== intent.tickLower || state.position.tickUpperIndex !== intent.tickUpper) fail('ORCA_POSITION_RANGE_MISMATCH');
    if (state.position.rewardOwed.some(r => r !== '0')) fail('ORCA_POSITION_REWARDS_UNSUPPORTED');
    const liquidity = BigInt(state.position.liquidity);
    if (operation === 'COLLECT') {
      // Fees only: no liquidity, no principal, no close. The program refuses update_fees_and_rewards on a position without liquidity (LiquidityZero),
      // and such a position accrues nothing new, so its stored fee_owed is collected without a refresh.
      plan = { operation, liquidityDelta: '0', tokenA: '0', tokenB: '0', wrapLamports: '0', tickLower: intent.tickLower, tickUpper: intent.tickUpper, decrease: false, close: false,
        ...liquidity > 0n ? { refreshFees: true as const } : {} };
      expected = { liquidity: '0', amountA: '0', amountB: '0', positionLiquidityAfter: liquidity.toString() };
    } else {
      const delta = operation === 'EXIT' ? liquidity : liquidity * BigInt(partBps!) / 10_000n;
      if (operation === 'DECREASE_PARTIAL' && (delta === 0n || delta >= liquidity)) fail(liquidity === 0n ? 'ORCA_POSITION_EMPTY' : 'ORCA_LIQUIDITY_PART_INVALID');
      const out = orcaLiquidityAmounts(poolState, intent.tickLower, intent.tickUpper, delta, false);
      plan = { operation, liquidityDelta: delta.toString(), tokenA: slipDown(out.amount0, intent.slippageBps).toString(), tokenB: slipDown(out.amount1, intent.slippageBps).toString(),
        wrapLamports: '0', tickLower: intent.tickLower, tickUpper: intent.tickUpper, decrease: delta > 0n, close: operation === 'EXIT' };
      expected = { liquidity: delta.toString(), amountA: out.amount0.toString(), amountB: out.amount1.toString(), positionLiquidityAfter: (liquidity - delta).toString() };
    }
  }
  const signers = operation === 'OPEN' ? [owner, positionMint] : [owner];
  const latest = rpcContextValue(await rpc('getLatestBlockhash', [{ commitment: 'confirmed' }]));
  const blockhash = solanaAddress(latest.blockhash), lastValidBlockHeight = latest.lastValidBlockHeight;
  if (!Number.isSafeInteger(lastValidBlockHeight)) fail('SOLANA_RPC_INVALID');
  const build = (units: number) => {
    const instructions = orcaLiquidityInstructions(accounts, plan, units, profile);
    const compiled = compileMessageV0(owner, instructions, blockhash, {});
    if (compiled.header[0] !== signers.length || signers.some((s, i) => compiled.staticKeys[i] !== s)) fail('ORCA_LIQUIDITY_UNEXPECTED_SIGNER');
    const bytes = serializeMessageV0(compiled);
    if (bytes.length > 1_232 - 1 - 64 * signers.length) fail('SOLANA_TRANSACTION_TOO_LARGE');
    return { instructions, bytes };
  };
  const addresses = balanceKeys(accounts, POOL);
  // At the profile's compute limit: it also proves that the wallet can pay the highest fee this Review authorizes.
  const probe = await simulateMessage(rpc, build(profile.maximumComputeUnits).bytes, signers.length, addresses);
  const units = Math.min(profile.maximumComputeUnits, Math.ceil(probe.unitsConsumed * 1.2) + 10_000);
  const final = build(units);
  assertLiquidityMessageRoundTrip(final.bytes, final.instructions, signers);
  const instructionSummary = summarizeOrcaLiquidityInstructions(final.instructions);
  const simulated = await simulateMessage(rpc, final.bytes, signers.length, addresses);
  const post = readBalances(slot, accounts, simulated.accounts, POOL);
  const fee = BigInt(orcaLiquidityFee(signers.length, units, profile.computeUnitPriceMicroLamports)), maximumFee = maximumFeeOf(signers.length, profile);
  const result = assessOrcaLiquidityEffects({ operation, plan, accounts, pre, post, logs: simulated.allLogs, feeLamports: fee, owner, profile });
  // The program's own amounts must equal Gryloo's independent integer math against the same pool state.
  if (operation === 'OPEN' ? result.depositedA !== expected.amountA || result.depositedB !== expected.amountB
      : result.withdrawnPrincipalA !== expected.amountA || result.withdrawnPrincipalB !== expected.amountB) fail('ORCA_LIQUIDITY_MATH_MISMATCH');
  // Never ask the owner to pay a network fee to collect nothing: the program's own simulated payout must be non-zero in at least one token.
  if (operation === 'COLLECT' && result.collectedFeesA === '0' && result.collectedFeesB === '0') fail('ORCA_POSITION_NOTHING_TO_COLLECT');
  const simulationResult: OrcaLiquiditySimulation = { slot, unitsConsumed: simulated.unitsConsumed, logs: simulated.logs, pre, post, ...result };
  const rent = BigInt(result.rentPaidLamports);
  const expiresAt = new Date(now + profile.reviewTtlSeconds * 1000).toISOString();
  const message = toBase64(final.bytes), messageHash = sha256Hex(final.bytes);
  const token0 = { symbol: profile.token0.symbol, mint: profile.token0.mint, decimals: profile.token0.decimals };
  const token1 = { symbol: profile.token1.symbol, mint: profile.token1.mint, decimals: profile.token1.decimals };
  const range = { tickLower: intent.tickLower, tickUpper: intent.tickUpper, lowerPrice: orcaPriceFromSqrtPrice(orcaSqrtPriceAtTick(intent.tickLower), token0.decimals, token1.decimals),
    upperPrice: orcaPriceFromSqrtPrice(orcaSqrtPriceAtTick(intent.tickUpper), token0.decimals, token1.decimals),
    state: orcaLiquidityAmounts(poolState, intent.tickLower, intent.tickUpper, 0n, false).state };
  const poolView = { address: pool.address, tickSpacing: pool.tickSpacing, feeRate: pool.feeRate, liquidity: pool.liquidity, sqrtPrice: pool.sqrtPrice,
    tickCurrentIndex: pool.tickCurrentIndex, slot: pool.slot, price: orcaPriceFromSqrtPrice(sqrtPrice, token0.decimals, token1.decimals) };
  const artifacts = buildOrcaLiquidityArtifacts({ workflow, intent, operation, plan, pool: poolView, messageHash, observedAt, expiresAt, lastValidBlockHeight: lastValidBlockHeight as number,
    maximumNetworkCostLamports: BigInt(maximumFee) + rent, positionMint, profile,
    ...operation === 'COLLECT' ? { collectedFees: { a: result.collectedFeesA, b: result.collectedFeesB } } : {} });
  const review: Omit<OrcaLiquidityReview, 'commitment'> = { format: 'gryloo.orca-liquidity-review.v1', operation, provider: 'Orca Whirlpools', workflow, nodeId: intent.nodeId,
    chain: profile.chain, cluster: profile.cluster, genesisHash: profile.genesisHash, owner, program: P.whirlpool, whirlpoolsConfig: profile.whirlpoolsConfig, token0, token1, intent, partBps,
    pool: poolView, range, operationPlan: plan, expected,
    accounts: { ...accounts, tokenProgramPosition: P.token2022, vaultA: POOL.tokenVaultA, vaultB: POOL.tokenVaultB,
      mayBeCreated: operation === 'OPEN' ? [accounts.ownerTokenA, ...pre.tokenB === null ? [accounts.ownerTokenB] : [], accounts.position, positionMint, accounts.positionTokenAccount]
        : [accounts.ownerTokenA, ...pre.tokenB === null ? [accounts.ownerTokenB] : []] },
    signers, programs: [...new Set(final.instructions.map(ix => ix.programId))], instructionSummary, blockhash, lastValidBlockHeight: lastValidBlockHeight as number,
    computeUnitLimit: units, estimatedFeeLamports: fee.toString(), maximumFeeLamports: maximumFee, estimatedRentLamports: rent.toString(),
    ownerBalances: { lamports: pre.ownerLamports, tokenA: pre.tokenA, tokenB: pre.tokenB }, message, messageHash,
    unsignedTransaction: toBase64(serializeSignedTransaction(new Array<null>(signers.length).fill(null), final.bytes)), simulationResult, observedAt, expiresAt, ...artifacts };
  return { ...review, commitment: solanaSwapHash(review) };
}

/**
 * Shared effect assessment for simulation post-states and finalized transactions: events must match the plan exactly,
 * principal comes from Liquidity* events, collected fees are the remaining vault outflow, and no other owner asset moves.
 * A COLLECT has no Liquidity* event at all, so its whole vault outflow is fees and none of it can ever be principal.
 */
export function assessOrcaLiquidityEffects(input: { operation: OrcaLiquidityOperation; plan: OrcaLiquidityPlan; accounts: OrcaLiquidityAccounts;
  pre: OrcaLiquidityBalances; post: OrcaLiquidityBalances; logs: readonly string[]; feeLamports: bigint; owner: string; profile: OrcaLiquidityProfile;
  /** False for finalized-transaction reconciliation, where only transaction-time facts (events, meta balances) are used. */
  positionState?: boolean }): Omit<OrcaLiquiditySimulation, 'slot' | 'unitsConsumed' | 'logs' | 'pre' | 'post'> {
  const { operation, plan, accounts: a, pre, post } = input, POOL = input.profile.pool;
  if (plan.operation !== operation) fail('ORCA_LIQUIDITY_PLAN_MISMATCH');
  assertOrcaLiquidityPlanShape(plan);
  const events = parseOrcaLiquidityEvents(input.logs).filter(e => e.whirlpool === POOL.address);
  const foreign = parseOrcaLiquidityEvents(input.logs).filter(e => e.whirlpool !== POOL.address || e.position !== a.position);
  if (foreign.length) fail('ORCA_LIQUIDITY_EVENT_MISMATCH');
  const of = (kind: OrcaLiquidityEvent['kind']) => events.filter(e => e.kind === kind);
  const range = (e: OrcaLiquidityEvent) => e.tickLower === plan.tickLower && e.tickUpper === plan.tickUpper;
  const vaultDeltaA = BigInt(post.vaultA) - BigInt(pre.vaultA), vaultDeltaB = BigInt(post.vaultB) - BigInt(pre.vaultB);
  const tokenBDelta = BigInt(post.tokenB ?? '0') - BigInt(pre.tokenB ?? '0');
  if (post.tokenA !== null) fail('ORCA_LIQUIDITY_WRAPPED_SOL_NOT_CLOSED');
  const createdB = pre.tokenB === null && post.tokenB !== null ? post.tokenBLamports === undefined ? TOKEN_ACCOUNT_RENT : BigInt(post.tokenBLamports) : 0n;
  const positionRent = (b: OrcaLiquidityBalances) => BigInt(b.positionLamports) + BigInt(b.positionMintLamports) + BigInt(b.positionTokenLamports);
  const lamportsDelta = BigInt(post.ownerLamports) - BigInt(pre.ownerLamports);
  let depositedA = 0n, depositedB = 0n, principalA = 0n, principalB = 0n, feesA = 0n, feesB = 0n, rentPaid = createdB, rentRefunded = 0n;
  const created: string[] = [...createdB ? [a.ownerTokenB] : []], closed: string[] = [];
  if (operation === 'OPEN') {
    const opened = of('PositionOpened'), increased = of('LiquidityIncreased');
    if (opened.length !== 1 || increased.length !== 1 || of('LiquidityDecreased').length || !range(opened[0]!) || !range(increased[0]!) ||
        increased[0]!.liquidity !== plan.liquidityDelta) fail('ORCA_LIQUIDITY_EVENT_MISMATCH');
    depositedA = BigInt(increased[0]!.tokenA!); depositedB = BigInt(increased[0]!.tokenB!);
    if (depositedA > BigInt(plan.tokenA) || depositedB > BigInt(plan.tokenB)) fail('ORCA_LIQUIDITY_TOKEN_MAX_EXCEEDED');
    if (input.positionState !== false && (!post.position || post.position.liquidity !== plan.liquidityDelta || post.position.positionMint !== a.positionMint ||
        post.position.tickLowerIndex !== plan.tickLower || post.position.tickUpperIndex !== plan.tickUpper)) fail('ORCA_POSITION_STATE_MISMATCH');
    if (opened[0]!.position !== a.position || BigInt(post.positionLamports) === 0n || BigInt(post.positionMintLamports) === 0n || BigInt(post.positionTokenLamports) === 0n)
      fail('ORCA_POSITION_STATE_MISMATCH');
    rentPaid += positionRent(post); created.push(a.position, a.positionMint, a.positionTokenAccount);
    if (vaultDeltaA !== depositedA || vaultDeltaB !== depositedB || -tokenBDelta !== depositedB) fail('ORCA_LIQUIDITY_BALANCE_MISMATCH');
    if (-lamportsDelta !== depositedA + rentPaid + input.feeLamports) fail('ORCA_LIQUIDITY_BALANCE_MISMATCH');
  } else {
    const decreased = of('LiquidityDecreased');
    if (of('PositionOpened').length || of('LiquidityIncreased').length || decreased.length !== (plan.decrease ? 1 : 0)) fail('ORCA_LIQUIDITY_EVENT_MISMATCH');
    // A collect never changes liquidity: any liquidity event fails closed instead of being read as principal.
    if (operation === 'COLLECT' && (plan.decrease || plan.close || decreased.length)) fail('ORCA_LIQUIDITY_EVENT_MISMATCH');
    if (plan.decrease) {
      const d = decreased[0]!;
      if (!range(d) || d.liquidity !== plan.liquidityDelta) fail('ORCA_LIQUIDITY_EVENT_MISMATCH');
      principalA = BigInt(d.tokenA!); principalB = BigInt(d.tokenB!);
      if (principalA < BigInt(plan.tokenA) || principalB < BigInt(plan.tokenB)) fail('ORCA_LIQUIDITY_MINIMUM_VIOLATED');
    }
    // Principal returned by decrease_liquidity is never classified as fees: fees are the vault outflow beyond the principal event.
    feesA = -vaultDeltaA - principalA; feesB = -vaultDeltaB - principalB;
    if (feesA < 0n || feesB < 0n || tokenBDelta !== principalB + feesB) fail('ORCA_LIQUIDITY_BALANCE_MISMATCH');
    if (plan.close) {
      if (post.position || BigInt(post.positionLamports) !== 0n || BigInt(post.positionMintLamports) !== 0n || BigInt(post.positionTokenLamports) !== 0n) fail('ORCA_POSITION_NOT_CLOSED');
      rentRefunded = positionRent(pre); closed.push(a.position, a.positionMint, a.positionTokenAccount);
    } else if (input.positionState !== false) {
      const expectedAfter = (BigInt(pre.position?.liquidity ?? '0') - BigInt(plan.liquidityDelta)).toString();
      if (!post.position || post.position.liquidity !== expectedAfter || post.position.feeOwedA !== '0' || post.position.feeOwedB !== '0') fail('ORCA_POSITION_STATE_MISMATCH');
      // The COLLECT refresh and a partial decrease also checkpoint rewards (decrease_liquidity_v2 updates them like update_fees_and_rewards): a
      // reward either would leave owed is one FloFi cannot collect and one that would then block every later operation, the exit included.
      // Simulation only (the reconciler passes positionState: false): a settled transaction is never re-judged by this rule (flofi-liquidity #6).
      if ((operation === 'COLLECT' || operation === 'DECREASE_PARTIAL') && post.position!.rewardOwed.some(r => r !== '0')) fail('ORCA_POSITION_REWARDS_UNSUPPORTED');
    }
    if (lamportsDelta !== principalA + feesA + rentRefunded - rentPaid - input.feeLamports) fail('ORCA_LIQUIDITY_BALANCE_MISMATCH');
  }
  return { events, depositedA: depositedA.toString(), depositedB: depositedB.toString(), withdrawnPrincipalA: principalA.toString(), withdrawnPrincipalB: principalB.toString(),
    collectedFeesA: feesA.toString(), collectedFeesB: feesB.toString(), rentPaidLamports: rentPaid.toString(), rentRefundedLamports: rentRefunded.toString(),
    feeLamports: input.feeLamports.toString(), createdAccounts: created, closedAccounts: closed,
    residualTokenA: operation === 'OPEN' ? (BigInt(plan.wrapLamports) - depositedA).toString() : '0',
    residualTokenB: operation === 'OPEN' ? (BigInt(pre.tokenB ?? '0') - depositedB).toString() : (post.tokenB ?? '0') };
}

/**
 * The frozen v1 artifact chain for one liquidity operation. `collectedFees` (COLLECT only, required there) is the program's own simulated fee payout:
 * the expected output, with zero as minimum and adverse because fees are whatever the position has earned when the transaction lands.
 */
export function buildOrcaLiquidityArtifacts(input: { workflow: SemanticWorkflow; intent: OrcaLiquidityIntent; operation: OrcaLiquidityOperation; plan: Pick<OrcaLiquidityPlan, 'tokenA' | 'tokenB' | 'refreshFees'>;
  pool: object; messageHash: string; observedAt: string; expiresAt: string; lastValidBlockHeight: number; maximumNetworkCostLamports: bigint;
  positionMint: string; profile: SolanaLiquidityProfile; collectedFees?: { a: string; b: string };
  /**
   * BUILD-FLOFI-CLAIM-AND-YIELD-AUTOMATION-001: another engine of the same action (Meteora DLMM). Its withdrawal has no minimum, so what the simulation
   * paid is the expected output and zero is the minimum. Absent for Orca, whose artifacts keep their exact bytes.
   */
  engine?: { prefix: string; program: string; functionIds: string[]; withdrawn: { a: string; b: string } } }): OrcaLiquidityArtifacts {
  const { workflow, intent, plan, profile, engine } = input, chain = profile.chain, prefix = engine?.prefix ?? 'orca-liquidity', adapter = { id: profile.adapterId, version: '1.0.0' };
  const issuer = engine?.program ?? P.whirlpool;
  const semanticHash = solanaSwapArtifactHash('semantic-workflow', workflow);
  const asset0 = { chainId: chain, address: profile.token0.mint, decimals: profile.token0.decimals }, asset1 = { chainId: chain, address: profile.token1.mint, decimals: profile.token1.decimals };
  const positionAsset = { chainId: chain, address: issuer, decimals: 0 };
  const contract = { chainId: chain, address: issuer, version: profile.contractVersion };
  const artifactSet: ArtifactSet = { schemaVersion: '1.0.0', artifactSetId: `${prefix}-artifacts`, semanticWorkflowHash: semanticHash,
    artifacts: [{ artifactId: `${prefix}-pool-state`, nodeId: intent.nodeId, artifactHash: solanaSwapHash({ pool: input.pool, plan, positionMint: input.positionMint, messageHash: input.messageHash }) }] };
  const artifactHash = solanaSwapArtifactHash('artifact-set', artifactSet);
  const one = (asset: typeof positionAsset, amount: string) => ({ asset, amount });
  const fees = input.operation === 'COLLECT' ? input.collectedFees ?? fail('ORCA_LIQUIDITY_INPUT_INVALID') : null;
  if (fees && ![fees.a, fees.b].every(v => /^(0|[1-9][0-9]{0,19})$/.test(v))) fail('ORCA_LIQUIDITY_INPUT_INVALID');
  const outputs = input.operation === 'OPEN' ? [{ nodeId: intent.nodeId, outputId: 'position-nft', expected: one(positionAsset, '1'), minimum: one(positionAsset, '1'), adverse: one(positionAsset, '1') }]
    : fees ? [{ nodeId: intent.nodeId, outputId: 'collected-fee-token0', expected: one(asset0 as never, fees.a), minimum: one(asset0 as never, '0'), adverse: one(asset0 as never, '0') },
      { nodeId: intent.nodeId, outputId: 'collected-fee-token1', expected: one(asset1 as never, fees.b), minimum: one(asset1 as never, '0'), adverse: one(asset1 as never, '0') }]
    : [{ nodeId: intent.nodeId, outputId: 'withdrawn-token0', expected: one(asset0 as never, engine?.withdrawn.a ?? plan.tokenA), minimum: one(asset0 as never, plan.tokenA), adverse: one(asset0 as never, plan.tokenA) },
      { nodeId: intent.nodeId, outputId: 'withdrawn-token1', expected: one(asset1 as never, engine?.withdrawn.b ?? plan.tokenB), minimum: one(asset1 as never, plan.tokenB), adverse: one(asset1 as never, plan.tokenB) }];
  const simulation: SimulationBundle = { schemaVersion: '1.0.0', simulationId: `${prefix}-simulation`, semanticWorkflowRevision: workflow.revision,
    semanticWorkflowHash: semanticHash, artifactSetHash: artifactHash, adapters: [adapter], contracts: [contract], outputs, propagatedOutputs: [], failurePaths: [],
    uncertainty: [], unsupportedAssumptions: [], freshness: { observedAt: input.observedAt, expiresAt: input.expiresAt, maximumAgeSeconds: profile.reviewTtlSeconds } };
  const simulationHash = solanaSwapArtifactHash('simulation-bundle', simulation), owner = { chainId: chain, address: intent.owner };
  const spendLimits = input.operation === 'OPEN' ? [{ asset: asset0, maximumAmount: plan.tokenA, maximumPerStepAmount: plan.tokenA, maximumCumulativeAmount: plan.tokenA },
    { asset: asset1, maximumAmount: plan.tokenB, maximumPerStepAmount: plan.tokenB, maximumCumulativeAmount: plan.tokenB }] : [];
  const gasBudgets = [{ asset: { chainId: chain, nativeId: 'SOL', decimals: 9 }, maximumAmount: input.maximumNetworkCostLamports.toString() }];
  const recovery = { failurePolicy: 'ABORT' as const, residualAssetRecipient: owner, maximumAttemptsPerStep: 1, requiresHumanReview: true as const };
  const providers = { kind: 'FIXED' as const, providerId: profile.adapterId };
  const opens = 'open-position-with-token-extensions';
  const functionIds = engine ? engine.functionIds : input.operation === 'OPEN' ? [opens, 'increase-liquidity-v2']
    : input.operation === 'COLLECT' ? [...plan.refreshFees === true ? ['update-fees-and-rewards'] : [], 'collect-fees-v2']
    : ['decrease-liquidity-v2', 'collect-fees-v2', ...input.operation === 'EXIT' ? ['close-position-with-token-extensions'] : []];
  const policy: AuthorizationPolicy = { schemaVersion: '1.0.0', policyId: `${prefix}-policy`, semanticWorkflowHash: semanticHash, artifactSetHash: artifactHash, simulationHash,
    requiredAuthorizationClass: 'MODE_A', allowlists: { owners: [owner], accounts: [owner], recipients: [owner], chains: [chain], adapters: [adapter], protocols: [profile.protocol],
      contracts: [contract], functions: functionIds.map(functionId => ({ chainId: chain, contract: issuer, functionId })) },
    budgetReservation: { rule: 'RESERVE_BEFORE_SUBMISSION', concurrentConsumption: 'CUMULATIVE_ACROSS_BRANCHES', implementation: 'NOT_IMPLEMENTED' },
    spendLimits, maximumSlippageBps: intent.slippageBps, gasBudgets, feeBudgets: [], oracleRules: [], accountRiskRules: [], checkpointRules: [], providers,
    nonce: String(input.lastValidBlockHeight), deadline: input.expiresAt, revocationEpoch: workflow.revision, recovery, enforcement: 'NOT_ENFORCED' };
  const policyHash = solanaSwapArtifactHash('authorization-policy', policy);
  const manifest: StrategyManifest = { schemaVersion: '1.0.0', manifestId: `${prefix}-manifest`, semanticWorkflowRevision: workflow.revision, semanticWorkflowHash: semanticHash,
    artifactSetHash: artifactHash, simulationHash, policyHash, authorizationMode: 'MODE_A', owner, executor: null, expiresAt: input.expiresAt, nonce: String(input.lastValidBlockHeight),
    revocationEpoch: workflow.revision, spendLimits, maximumSlippageBps: intent.slippageBps, gasBudgets, feeBudgets: [], providers, recovery, enforcement: 'NOT_ENFORCED' };
  const manifestHash = solanaSwapArtifactHash('strategy-manifest', manifest);
  const plan_: ExecutionPlan = { schemaVersion: '1.0.0', executionPlanId: `${prefix}-plan`, semanticWorkflowHash: semanticHash, manifestHash,
    segments: [{ segmentId: `${prefix}-segment`, chainId: chain, dependencies: [], steps: [{ stepId: `${prefix}-${input.operation.toLowerCase().replaceAll('_', '-')}`, nodeId: intent.nodeId,
      chainId: chain, adapter, dependencies: [], requiredAuthorizationClass: 'MODE_A', executionKind: 'DIRECT_TRANSACTION', payloadHash: input.messageHash }] }],
    checkpointIds: [], enforcement: 'NOT_ENFORCED' };
  solanaSwapArtifactHash('execution-plan', plan_);
  return { artifactSet, simulation, policy, manifest, plan: plan_ };
}

/**
 * Review/Execute guard: commitment, semantic revision, owner, freshness, blockhash validity, and the reviewed bytes must
 * still decode to exactly the planned Orca instructions on the verified pool for this owner and position.
 */
export function assertOrcaLiquidityReview(review: OrcaLiquidityReview, workflow: SemanticWorkflow, owner: string, blockHeight: number, now = Date.now()): void {
  const { commitment, ...content } = review, profile = orcaLiquidityProfile(review.chain);
  if (review.format !== 'gryloo.orca-liquidity-review.v1' || !profile || review.cluster !== profile.cluster || review.genesisHash !== profile.genesisHash ||
      solanaSwapHash(content) !== commitment) fail('ORCA_LIQUIDITY_AUTHORIZATION_INVALID');
  if (solanaSwapArtifactHash('semantic-workflow', workflow) !== review.manifest.semanticWorkflowHash) fail('ORCA_LIQUIDITY_SEMANTIC_REVISION_CHANGED');
  if (owner !== review.owner) fail('ORCA_LIQUIDITY_WRONG_OWNER');
  if (now >= Date.parse(review.expiresAt) || now < Date.parse(review.observedAt)) fail('ORCA_LIQUIDITY_REVIEW_STALE');
  if (!Number.isSafeInteger(blockHeight) || blockHeight >= review.lastValidBlockHeight - 20) fail('ORCA_LIQUIDITY_REVIEW_STALE');
  const { intent, profile: workflowProfile } = liquidityIntent(workflow, owner);
  if (workflowProfile.chain !== profile!.chain || JSON.stringify(intent) !== JSON.stringify(review.intent)) fail('ORCA_LIQUIDITY_SEMANTIC_REVISION_CHANGED');
  const bytes = fromBase64(review.message);
  const step = review.plan.segments[0]?.steps[0];
  if (sha256Hex(bytes) !== review.messageHash || step?.executionKind !== 'DIRECT_TRANSACTION' || step.payloadHash !== review.messageHash ||
      toBase64(serializeSignedTransaction(new Array<null>(review.signers.length).fill(null), bytes)) !== review.unsignedTransaction) fail('ORCA_LIQUIDITY_TRANSACTION_CHANGED');
  const expectedSigners = review.operation === 'OPEN' ? [review.owner, review.accounts.positionMint] : [review.owner];
  if (JSON.stringify(review.signers) !== JSON.stringify(expectedSigners)) fail('ORCA_LIQUIDITY_TRANSACTION_CHANGED');
  if (review.maximumFeeLamports !== undefined && review.maximumFeeLamports !== maximumFeeOf(review.signers.length, profile!)) fail('ORCA_LIQUIDITY_AUTHORIZATION_INVALID');
  // The rebuilt instructions come from the plan, so the plan must be the Review's own operation (a withdrawal or collect is never an OPEN).
  if (review.operationPlan.operation !== review.operation) fail('ORCA_LIQUIDITY_TRANSACTION_CHANGED');
  // Defense in depth: rebuild the planned instructions and require byte-identical decoded instructions.
  const accounts = orcaLiquidityAccounts(review.owner, review.accounts.positionMint, intent.tickLower, intent.tickUpper, profile!);
  if (JSON.stringify(accounts) !== JSON.stringify({ owner: review.accounts.owner, ownerTokenA: review.accounts.ownerTokenA, ownerTokenB: review.accounts.ownerTokenB,
      positionMint: review.accounts.positionMint, position: review.accounts.position, positionTokenAccount: review.accounts.positionTokenAccount,
      tickArrayLower: review.accounts.tickArrayLower, tickArrayUpper: review.accounts.tickArrayUpper })) fail('ORCA_LIQUIDITY_TRANSACTION_CHANGED');
  try { assertLiquidityMessageRoundTrip(bytes, orcaLiquidityInstructions(accounts, review.operationPlan, review.computeUnitLimit, profile!), expectedSigners); }
  catch { fail('ORCA_LIQUIDITY_TRANSACTION_CHANGED'); }
  if (parseMessageV0(bytes).blockhash !== review.blockhash) fail('ORCA_LIQUIDITY_TRANSACTION_CHANGED');
}
/**
 * The returned transaction must carry the reviewed message (or it plus only verified Lighthouse assertions, which keep the
 * reviewed signer slots, or its fee settings changed inside the ceiling the Review authorized) and a valid signature from every reviewed signer (owner, and for OPEN the client-side position-mint
 * key) over exactly that message. Any other difference fails closed.
 */
export function verifySignedOrcaLiquidityTransaction(review: Pick<OrcaLiquidityReview, 'message' | 'signers' | 'maximumFeeLamports'>, signedBase64: unknown): SignedSolanaTransaction {
  const bytes = fromBase64(signedBase64, 2048);
  let parsed: { signatures: Uint8Array[]; message: Uint8Array };
  try { parsed = parseTransaction(bytes); } catch { return fail('ORCA_LIQUIDITY_TRANSACTION_CHANGED'); }
  if (parsed.signatures.length !== review.signers.length) fail('ORCA_LIQUIDITY_TRANSACTION_CHANGED');
  let walletGuard: SolanaWalletGuard | null;
  try { walletGuard = verifySolanaWalletGuard(fromBase64(review.message), parsed.message, {}, orcaLiquidityFeeAuthorization(review)); } catch { return fail('ORCA_LIQUIDITY_TRANSACTION_CHANGED'); }
  review.signers.forEach((signer, i) => { if (!verifyEd25519(parsed.signatures[i]!, parsed.message, signer)) fail(i === 0 ? 'ORCA_LIQUIDITY_SIGNATURE_INVALID' : 'ORCA_LIQUIDITY_POSITION_SIGNATURE_INVALID'); });
  return { signature: base58Encode(parsed.signatures[0]!), transaction: toBase64(bytes), ...walletGuard ? { walletGuard } : {} };
}
/** Pool price for the authoring helper (read-only). */
export async function readOrcaLiquidityPrice(rpc: SolanaRpc, profile: OrcaLiquidityProfile, bandBps = 1_000) {
  await verifySolanaCluster(rpc, profile.genesisHash);
  const pool = await readOrcaLiquidityPool(rpc, profile), sqrtPrice = BigInt(pool.sqrtPrice), { decimals: d0 } = profile.token0, { decimals: d1 } = profile.token1;
  const band = orcaPriceBandAround(sqrtPrice, bandBps, d0, d1);
  return { pool: pool.address, slot: pool.slot, tickCurrentIndex: pool.tickCurrentIndex, tickSpacing: pool.tickSpacing,
    price: orcaPriceFromSqrtPrice(sqrtPrice, d0, d1), ...band, ...orcaAlignPriceRange(band.lowerPrice, band.upperPrice, profile.pool.tickSpacing, d0, d1) };
}
/** Read the owner's position and authority (read-only), for Inspect and recovery. */
export async function inspectOrcaPosition(rpc: SolanaRpc, owner: string, positionMint: string, profile: OrcaLiquidityProfile) {
  await verifySolanaCluster(rpc, profile.genesisHash);
  const accounts = orcaLiquidityAccounts(solanaAddress(owner), solanaAddress(positionMint), 0, profile.pool.tickSpacing, profile);
  const { slot, accounts: read } = await readSolanaAccounts(rpc, [accounts.position, accounts.positionTokenAccount, positionMint]);
  if (!read[0] && !read[1] && !read[2]) return { slot, exists: false as const, position: null, tokenAccount: null };
  const state = verifyOrcaPosition(owner, positionMint, read[0] ?? null, read[1] ?? null, profile);
  return { slot, exists: true as const, ...state };
}
