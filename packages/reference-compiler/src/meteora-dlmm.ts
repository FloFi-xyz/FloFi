// SPDX-License-Identifier: AGPL-3.0-only
import { meteoraLiquidityProfile, METEORA_DLMM_MAINNET_LIQUIDITY as program, type MeteoraLiquidityProfile, type OrcaLiquidityOperation } from '@defi-workflow-engine/action-registry';
import { CONCENTRATED_LIQUIDITY_ACTION, readConcentratedLiquidity, readConcentratedLiquidityManagement, type ConcentratedLiquidityManagement,
  type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { associatedTokenAddress, base58Decode, base58Encode, compileMessageV0, decodeTokenAccount, findProgramAddress, fromBase64, parseMessageV0, publicKeyBytes, readU16, readU64,
  serializeMessageV0, serializeSignedTransaction, sha256Hex, solanaAddress, toBase64, u32Bytes, u64Bytes, type SolanaInstruction } from './solana.js';
import { decodeRpcAccount, readSolanaAccounts, rpcContextValue, setComputeUnitLimit, setComputeUnitPrice, solanaRecord, solanaRpcU64, solanaSwapArtifactHash, solanaSwapHash,
  verifySolanaCluster, type RawSolanaAccount, type SolanaRpc } from './solana-swap.js';
import { assertLiquidityMessageRoundTrip, buildOrcaLiquidityArtifacts, type OrcaLiquidityArtifacts, type OrcaLiquidityIntent, type OrcaLiquidityRequest,
  type OrcaRangeState } from './orca-liquidity.js';

/**
 * BUILD-FLOFI-CLAIM-AND-YIELD-AUTOMATION-001: the canonical `asset.liquidity.concentrated` action on Solana mainnet-beta through Meteora DLMM. The same
 * lifecycle, Review, artifact chain and single-transaction rules as Orca Whirlpools (`orca-liquidity.ts`); the protocol of the node selects this engine.
 * FloFi builds every instruction itself from the published IDL (0.13.1), compiles the exact v0 message and simulates it read-only. Nothing signs or sends.
 *
 * One reviewed transaction each:
 *  - OPEN: wrap SOL, initialize_position2, add_liquidity_by_strategy2 (Spot), unwrap. Signers: owner + the new position account.
 *  - DECREASE_PARTIAL: remove_liquidity_by_range2 (part of every bin) + claim_fee2. Signer: owner.
 *  - EXIT: remove_liquidity_by_range2 (all) + claim_fee2 + close_position2. Signer: owner. The position's rent returns to the owner.
 *  - COLLECT: claim_fee2 only. No liquidity moves and the position stays open.
 *
 * Two facts of DLMM the Review must state, because Orca differs:
 *  - A deposit is not limited by a ratio of the two tokens. SOL goes to the prices above the current one and USDC to the current price and below.
 *  - A withdrawal has no minimum in its instruction. Each price of the position pays its own share at its own price, so what changes between Review and
 *    landing is how much of it is SOL and how much USDC.
 */
const P = program.programs;
const fail = (code: string, cause?: unknown): never => { throw cause === undefined ? new Error(code) : new Error(code, { cause }); };
export function requireMeteoraLiquidityProfile(chain: string): MeteoraLiquidityProfile { return meteoraLiquidityProfile(chain) ?? fail('SOLANA_CLUSTER_UNSUPPORTED'); }
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');
const utf8 = (text: string) => new TextEncoder().encode(text);
const view = (data: Uint8Array) => new DataView(data.buffer, data.byteOffset, data.byteLength);
const u128 = (data: Uint8Array, at: number): bigint => readU64(data, at) + (readU64(data, at + 8) << 64n);
const i32 = (data: Uint8Array, at: number): number => view(data).getInt32(at, true);
const i32Bytes = (value: number): number[] => { const b = new Uint8Array(4); view(b).setInt32(0, value, true); return [...b]; };
const u16Bytes = (value: number): number[] => [value & 255, value >> 8];
const key = (data: Uint8Array, at: number) => base58Encode(data.slice(at, at + 32));
const disc = (name: keyof typeof program.instructions) => [...Buffer.from(program.instructions[name], 'hex')];
const NONE = P.system;

// ---------------------------------------------------------------------------------------------------------------
// Prices. price(bin) = (1 + binStep / 10,000)^bin in raw token Y per raw token X.
// ---------------------------------------------------------------------------------------------------------------
const SCALE = 192n;
/** The price of a bin with 192 fractional bits, by integer exponentiation; far finer than the program's own Q64.64. */
function scaledPrice(bin: number, binStep: number): bigint {
  if (!Number.isSafeInteger(bin) || bin < program.minTick || bin > program.maxTick) fail('METEORA_BIN_INVALID');
  let base = (BigInt(10_000 + binStep) << SCALE) / 10_000n, result = 1n << SCALE;
  for (let n = Math.abs(bin); n > 0; n >>= 1) { if (n & 1) result = result * base >> SCALE; base = base * base >> SCALE; }
  return bin >= 0 ? result : (1n << SCALE * 2n) / result;
}
const DECIMAL = /^(0|[1-9][0-9]{0,11})(?:\.([0-9]{1,12}))?$/;
/** Human price (token1 per token0, e.g. USDC per SOL) of a bin, with `places` decimals (floor). */
export function meteoraPriceOfBin(bin: number, profile: MeteoraLiquidityProfile = program, places = 6): string {
  const scaled = scaledPrice(bin, profile.pool.binStep) * 10n ** BigInt(profile.token0.decimals + places) / 10n ** BigInt(profile.token1.decimals) >> SCALE;
  const text = scaled.toString().padStart(places + 1, '0');
  return `${text.slice(0, -places)}.${text.slice(-places)}`;
}
function rawPrice(price: string, profile: MeteoraLiquidityProfile): bigint {
  const match = DECIMAL.exec(price);
  if (!match || /^0(\.0*)?$/.test(price)) fail('METEORA_PRICE_INVALID');
  const fraction = match![2] ?? '';
  return (BigInt(match![1]! + fraction) * 10n ** BigInt(profile.token1.decimals) << SCALE) / (10n ** BigInt(fraction.length + profile.token0.decimals));
}
/** The highest bin whose price is at or below `price`. */
export function meteoraBinAtPrice(price: string, profile: MeteoraLiquidityProfile = program): number {
  const target = rawPrice(price, profile), step = profile.pool.binStep;
  let lo: number = profile.minTick, hi: number = profile.maxTick;
  if (scaledPrice(lo, step) > target || scaledPrice(hi, step) < target) fail('METEORA_PRICE_INVALID');
  while (lo < hi) { const mid = Math.floor((lo + hi + 1) / 2); if (scaledPrice(mid, step) <= target) lo = mid; else hi = mid - 1; }
  return lo;
}
export const meteoraBinCount = (tickLower: number, tickUpper: number) => tickUpper - tickLower + 1;
/**
 * The bins that hold a human price range: the lower price rounds down and the upper one up, so the range always contains the requested one. A range that
 * needs more prices than one position holds is refused; it is never narrowed in silence.
 */
export function meteoraAlignPriceRange(lowerPrice: string, upperPrice: string, profile: MeteoraLiquidityProfile = program): { tickLower: number; tickUpper: number } {
  if (rawPrice(lowerPrice, profile) >= rawPrice(upperPrice, profile)) fail('METEORA_PRICE_RANGE_INVALID');
  const tickLower = meteoraBinAtPrice(lowerPrice, profile), below = meteoraBinAtPrice(upperPrice, profile);
  const tickUpper = scaledPrice(below, profile.pool.binStep) === rawPrice(upperPrice, profile) ? below : below + 1;
  if (tickLower >= tickUpper || tickUpper > profile.maxTick) fail('METEORA_PRICE_RANGE_INVALID');
  if (meteoraBinCount(tickLower, tickUpper) > profile.maximumBins) fail('METEORA_PRICE_RANGE_TOO_WIDE');
  return { tickLower, tickUpper };
}
/** The widest band around a bin that one position holds, as bins. */
export function meteoraWidestRange(activeBin: number, profile: MeteoraLiquidityProfile = program): { tickLower: number; tickUpper: number } {
  const half = Math.floor(profile.maximumBins / 2) - 1;
  return { tickLower: activeBin - half, tickUpper: activeBin + half };
}

// ---------------------------------------------------------------------------------------------------------------
// Accounts and instruction codec.
// ---------------------------------------------------------------------------------------------------------------
export const meteoraBinArrayIndex = (bin: number) => Math.floor(bin / program.binsPerArray);
export function meteoraBinArrayAddress(pool: string, index: number): string {
  const seed = new Uint8Array(8); view(seed).setBigInt64(0, BigInt(index), true);
  return findProgramAddress([utf8('bin_array'), publicKeyBytes(pool), seed], P.dlmm);
}
/** The bin arrays a range touches, in order. */
export function meteoraBinArrays(pool: string, tickLower: number, tickUpper: number): string[] {
  const first = meteoraBinArrayIndex(tickLower), last = meteoraBinArrayIndex(tickUpper);
  if (last - first > 20) fail('METEORA_PRICE_RANGE_TOO_WIDE');
  return Array.from({ length: last - first + 1 }, (_, i) => meteoraBinArrayAddress(pool, first + i));
}
export type MeteoraPool = { address: string; slot: number; activeBin: number; binStep: number; feeRate: number; status: number; rewardMints: string[] };
/** LbPair (904 bytes): the fields FloFi depends on, every one compared with the profile. */
export function decodeMeteoraPool(address: string, data: Uint8Array, slot: number, profile: MeteoraLiquidityProfile = program): MeteoraPool {
  const POOL = profile.pool;
  if (data.length !== 904 || hex(data.slice(0, 8)) !== profile.poolDiscriminator) fail('METEORA_POOL_MISMATCH');
  const pool = { baseFactor: readU16(data, 8), feePower: data[34]!, collectFeeMode: data[36]!, pairType: data[75]!, activeBin: i32(data, 76), binStep: readU16(data, 80), status: data[82]! };
  if (address !== POOL.address || pool.binStep !== POOL.binStep || pool.baseFactor !== POOL.baseFactor || pool.feePower !== 0 || pool.pairType !== 0 || pool.collectFeeMode !== 0 ||
      key(data, 88) !== POOL.tokenMintA || key(data, 120) !== POOL.tokenMintB || key(data, 152) !== POOL.tokenVaultA || key(data, 184) !== POOL.tokenVaultB ||
      data[880] !== 0 || data[881] !== 0) fail('METEORA_POOL_MISMATCH');
  if (pool.activeBin < profile.minTick || pool.activeBin > profile.maxTick) fail('METEORA_POOL_MISMATCH');
  return { address, slot, activeBin: pool.activeBin, binStep: pool.binStep, feeRate: pool.baseFactor * pool.binStep / 100, status: pool.status,
    rewardMints: [key(data, 264), key(data, 408)].filter(mint => mint !== NONE) };
}
/** One bin of a position: its share and the checkpoint of its fees and rewards. */
type PositionBin = { bin: number; share: bigint; feeX: bigint; feeY: bigint; pendingX: bigint; pendingY: bigint };
export type MeteoraPosition = { address: string; pool: string; owner: string; operator: string; feeOwner: string; lockReleasePoint: string; tickLower: number; tickUpper: number;
  /** The sum of the position's shares over its bins: zero exactly when it holds no liquidity. */ liquidity: string; rewardPending: boolean; bins: PositionBin[] };
const POSITION_BASE = 8_120, EXTRA_BIN = 112;
/** PositionV2: 70 bins in the account itself and, for a longer position, one 112-byte entry for each further bin. */
export function decodeMeteoraPosition(address: string, data: Uint8Array): MeteoraPosition {
  if (data.length < POSITION_BASE || (data.length - POSITION_BASE) % EXTRA_BIN !== 0 || hex(data.slice(0, 8)) !== program.positionDiscriminator) fail('METEORA_POSITION_INVALID');
  const tickLower = i32(data, 7912), tickUpper = i32(data, 7916), count = meteoraBinCount(tickLower, tickUpper);
  if (count < 1 || count > 70 + (data.length - POSITION_BASE) / EXTRA_BIN) fail('METEORA_POSITION_INVALID');
  let total = 0n, rewardPending = false;
  const bins = Array.from({ length: count }, (_, i): PositionBin => {
    const own = i < 70, extra = POSITION_BASE + (i - 70) * EXTRA_BIN;
    const share = u128(data, own ? 72 + i * 16 : extra), reward = own ? 1192 + i * 48 : extra + 16, fee = own ? 4552 + i * 48 : extra + 64;
    total += share;
    if (readU64(data, reward + 32) !== 0n || readU64(data, reward + 40) !== 0n) rewardPending = true;
    return { bin: tickLower + i, share, feeX: u128(data, fee), feeY: u128(data, fee + 16), pendingX: readU64(data, fee + 32), pendingY: readU64(data, fee + 40) };
  });
  return { address, pool: key(data, 8), owner: key(data, 40), operator: key(data, 7960), lockReleasePoint: readU64(data, 7992).toString(), feeOwner: key(data, 8001), tickLower, tickUpper,
    liquidity: total.toString(), rewardPending, bins };
}
type Bin = { amountX: bigint; amountY: bigint; supply: bigint; feeX: bigint; feeY: bigint };
export type MeteoraBins = ReadonlyMap<number, Bin>;
/** BinArray (10,136 bytes): 70 bins of 144 bytes each. */
export function decodeMeteoraBinArray(data: Uint8Array, pool: string): Map<number, Bin> {
  if (data.length !== 10_136 || hex(data.slice(0, 8)) !== program.binArrayDiscriminator || key(data, 24) !== pool) fail('METEORA_BIN_ARRAY_INVALID');
  const index = Number(view(data).getBigInt64(8, true)), bins = new Map<number, Bin>();
  for (let i = 0; i < 70; i++) {
    const at = 56 + i * 144;
    bins.set(index * 70 + i, { amountX: readU64(data, at), amountY: readU64(data, at + 8), supply: u128(data, at + 32), feeX: u128(data, at + 80), feeY: u128(data, at + 96) });
  }
  return bins;
}
export function meteoraBinsOf(accounts: readonly RawSolanaAccount[], pool: string): MeteoraBins {
  const bins = new Map<number, Bin>();
  for (const account of accounts) {
    if (!account || account.owner !== P.dlmm) fail('METEORA_BIN_ARRAY_UNINITIALIZED');
    for (const [bin, value] of decodeMeteoraBinArray(account!.data, pool)) bins.set(bin, value);
  }
  return bins;
}
export type MeteoraPositionAmounts = { /** Principal only. */ amountX: bigint; amountY: bigint; /** Trading fees earned and not claimed. Never part of the principal. */ feeX: bigint; feeY: bigint };
/**
 * What a position holds and what it earned, by the program's own integer math: a bin pays share / supply of its reserves, and
 * fees are the stored ones plus (share >> 64) x growth >> 64. `partBps` takes that part of every bin's share.
 */
export function meteoraPositionAmounts(position: MeteoraPosition, bins: MeteoraBins, partBps = 10_000): MeteoraPositionAmounts {
  const total = { amountX: 0n, amountY: 0n, feeX: 0n, feeY: 0n };
  for (const own of position.bins) {
    const bin = bins.get(own.bin) ?? fail('METEORA_BIN_ARRAY_UNINITIALIZED'), share = own.share * BigInt(partBps) / 10_000n;
    if (share > bin.supply) fail('METEORA_POSITION_INVALID');
    if (share > 0n) { total.amountX += bin.amountX * share / bin.supply; total.amountY += bin.amountY * share / bin.supply; }
    // Growth only rises. A bin that is behind what the position last saw was read from an older slot: that is no fee, and never a huge one.
    if (bin.feeX < own.feeX || bin.feeY < own.feeY) fail('SOLANA_RPC_INVALID');
    const whole = own.share >> 64n;
    total.feeX += own.pendingX + (whole * (bin.feeX - own.feeX) >> 64n); total.feeY += own.pendingY + (whole * (bin.feeY - own.feeY) >> 64n);
  }
  return total;
}
const rangeState = (activeBin: number, tickLower: number, tickUpper: number): OrcaRangeState => activeBin < tickLower ? 'BELOW_RANGE' : activeBin <= tickUpper ? 'IN_RANGE' : 'ABOVE_RANGE';
/** Value in raw token Y at one bin's price; compares two mixes of the same two tokens. */
const worth = (x: bigint, y: bigint, bin: number, step: number) => (x * scaledPrice(bin, step) >> SCALE) + y;

/** The verified pool, enabled and without rewards. A reward slot in use is refused: FloFi does not claim Meteora rewards. */
export async function readMeteoraPool(rpc: SolanaRpc, profile: MeteoraLiquidityProfile): Promise<MeteoraPool> {
  const { slot, accounts } = await readSolanaAccounts(rpc, [profile.pool.address]);
  return poolOf(accounts[0] ?? null, slot, profile);
}
function poolOf(account: RawSolanaAccount, slot: number, profile: MeteoraLiquidityProfile): MeteoraPool {
  if (!account || account.owner !== P.dlmm) fail('METEORA_POOL_MISMATCH');
  const pool = decodeMeteoraPool(profile.pool.address, account!.data, slot, profile);
  if (pool.rewardMints.length) fail('METEORA_POOL_REWARDS_UNSUPPORTED');
  return pool;
}
/** Why this wallet cannot manage a position here, or null when it can. */
export function meteoraPositionRefusal(position: MeteoraPosition, owner: string, profile: MeteoraLiquidityProfile): string | null {
  if (position.pool !== profile.pool.address) return 'ORCA_POSITION_POOL_MISMATCH';
  if (position.owner !== owner || position.operator !== NONE && position.operator !== owner || position.feeOwner !== NONE && position.feeOwner !== owner) return 'ORCA_POSITION_AUTHORITY_MISMATCH';
  if (meteoraBinCount(position.tickLower, position.tickUpper) > profile.maximumBins || position.bins.length > profile.maximumBins) return 'METEORA_POSITION_TOO_LONG';
  if (position.lockReleasePoint !== '0') return 'METEORA_POSITION_LOCKED';
  return position.rewardPending ? 'ORCA_POSITION_REWARDS_UNSUPPORTED' : null;
}
export function verifyMeteoraPosition(owner: string, address: string, account: RawSolanaAccount, profile: MeteoraLiquidityProfile): MeteoraPosition {
  if (!account) fail('ORCA_POSITION_NOT_FOUND');
  if (account!.owner !== P.dlmm) fail('ORCA_POSITION_INVALID');
  let position: MeteoraPosition;
  try { position = decodeMeteoraPosition(address, account!.data); } catch { return fail('ORCA_POSITION_INVALID'); }
  const refusal = meteoraPositionRefusal(position, owner, profile);
  return refusal ? fail(refusal) : position;
}

export type MeteoraLiquidityAccounts = { owner: string; ownerTokenA: string; ownerTokenB: string;
  /** The position account. `positionMint` is the name every record of this engine gives a position's identity; a DLMM position has no mint. */
  positionMint: string; position: string; binArrays: string[] };
export function meteoraLiquidityAccounts(owner: string, position: string, tickLower: number, tickUpper: number, profile: MeteoraLiquidityProfile): MeteoraLiquidityAccounts {
  return { owner, ownerTokenA: associatedTokenAddress(owner, profile.pool.tokenMintA, P.token, P.associatedToken), ownerTokenB: associatedTokenAddress(owner, profile.pool.tokenMintB, P.token, P.associatedToken),
    positionMint: position, position, binArrays: meteoraBinArrays(profile.pool.address, tickLower, tickUpper) };
}
export type MeteoraLiquidityPlan = { operation: OrcaLiquidityOperation; liquidityDelta: string; tokenA: string; tokenB: string; wrapLamports: string; tickLower: number; tickUpper: number;
  decrease: boolean; close: boolean;
  /** Part of every bin to remove; 10,000 for an EXIT, 0 when nothing is removed. */ removeBps: number;
  /** OPEN only: the current bin the deposit was planned at and how many bins it may have moved by when it lands. */ activeBin: number; maxActiveBinSlippage: number };
const m = (pubkey: string, isWritable: boolean, isSigner = false) => ({ pubkey, isSigner, isWritable });
const createAta = (owner: string, account: string, mint: string): SolanaInstruction => ({ programId: P.associatedToken, data: Uint8Array.of(1),
  accounts: [m(owner, true, true), m(account, true), m(owner, false), m(mint, false), m(P.system, false), m(P.token, false)] });
/** RemainingAccountsInfo with no slice: neither token has a transfer hook. */
const NO_SLICES = u32Bytes(0);
/** StrategyType::SpotImBalanced: the same amount at every price of a side. */
const SPOT = 6;
/** Every instruction is FloFi-built. Token accounts are the owner's own; the temporary wrapped-SOL account is opened and closed in the same transaction. */
export function meteoraLiquidityInstructions(a: MeteoraLiquidityAccounts, plan: MeteoraLiquidityPlan, units: number, profile: MeteoraLiquidityProfile): SolanaInstruction[] {
  const POOL = profile.pool, arrays = a.binArrays.map(address => m(address, true)), tail = [m(P.eventAuthority, false), m(P.dlmm, false)];
  const collect = plan.operation === 'COLLECT', open = plan.operation === 'OPEN';
  if (plan.decrease !== plan.removeBps > 0 || plan.close !== (plan.operation === 'EXIT') || collect && (plan.decrease || plan.liquidityDelta !== '0') || open === (plan.wrapLamports === '0' && plan.tokenB === '0'))
    fail('ORCA_LIQUIDITY_PLAN_MISMATCH');
  const unwrap: SolanaInstruction = { programId: P.token, data: Uint8Array.of(9), accounts: [m(a.ownerTokenA, true), m(a.owner, true), m(a.owner, false, true)] };
  const head = [setComputeUnitLimit(units), ...setComputeUnitPrice(profile.computeUnitPriceMicroLamports), createAta(a.owner, a.ownerTokenA, POOL.tokenMintA)];
  if (open) {
    const wrap = BigInt(plan.wrapLamports);
    return [...head,
      ...wrap > 0n ? [{ programId: P.system, data: Uint8Array.from([...u32Bytes(2), ...u64Bytes(wrap)]), accounts: [m(a.owner, true, true), m(a.ownerTokenA, true)] },
        { programId: P.token, data: Uint8Array.of(17), accounts: [m(a.ownerTokenA, true)] }] : [],
      createAta(a.owner, a.ownerTokenB, POOL.tokenMintB),
      { programId: P.dlmm, data: Uint8Array.from([...disc('initializePosition2'), ...i32Bytes(plan.tickLower), ...i32Bytes(meteoraBinCount(plan.tickLower, plan.tickUpper))]),
        accounts: [m(a.owner, true, true), m(a.position, true, true), m(POOL.address, false), m(a.owner, false, true), m(P.system, false), ...tail] },
      { programId: P.dlmm, data: Uint8Array.from([...disc('addLiquidityByStrategy2'), ...u64Bytes(BigInt(plan.tokenA)), ...u64Bytes(BigInt(plan.tokenB)), ...i32Bytes(plan.activeBin),
        ...i32Bytes(plan.maxActiveBinSlippage), ...i32Bytes(plan.tickLower), ...i32Bytes(plan.tickUpper), SPOT, ...new Uint8Array(64), ...NO_SLICES]),
        accounts: [m(a.position, true), m(POOL.address, true), m(P.dlmm, false), m(a.ownerTokenA, true), m(a.ownerTokenB, true), m(POOL.tokenVaultA, true), m(POOL.tokenVaultB, true),
          m(POOL.tokenMintA, false), m(POOL.tokenMintB, false), m(a.owner, false, true), m(P.token, false), m(P.token, false), ...tail, ...arrays] },
      unwrap];
  }
  return [...head, createAta(a.owner, a.ownerTokenB, POOL.tokenMintB),
    ...plan.decrease ? [{ programId: P.dlmm, data: Uint8Array.from([...disc('removeLiquidityByRange2'), ...i32Bytes(plan.tickLower), ...i32Bytes(plan.tickUpper), ...u16Bytes(plan.removeBps), ...NO_SLICES]),
      accounts: [m(a.position, true), m(POOL.address, true), m(P.dlmm, false), m(a.ownerTokenA, true), m(a.ownerTokenB, true), m(POOL.tokenVaultA, true), m(POOL.tokenVaultB, true),
        m(POOL.tokenMintA, false), m(POOL.tokenMintB, false), m(a.owner, false, true), m(P.token, false), m(P.token, false), m(P.memo, false), ...tail, ...arrays] }] : [],
    { programId: P.dlmm, data: Uint8Array.from([...disc('claimFee2'), ...i32Bytes(plan.tickLower), ...i32Bytes(plan.tickUpper), ...NO_SLICES]),
      accounts: [m(POOL.address, true), m(a.position, true), m(a.owner, false, true), m(POOL.tokenVaultA, true), m(POOL.tokenVaultB, true), m(a.ownerTokenA, true), m(a.ownerTokenB, true),
        m(POOL.tokenMintA, false), m(POOL.tokenMintB, false), m(P.token, false), m(P.token, false), m(P.memo, false), ...tail, ...arrays] },
    ...plan.close ? [{ programId: P.dlmm, data: Uint8Array.from(disc('closePosition2')), accounts: [m(a.position, true), m(a.owner, false, true), m(a.owner, true), ...tail] }] : [],
    unwrap];
}
export const METEORA_LIQUIDITY_TOP_LEVEL_PROGRAMS: readonly string[] = Object.freeze([P.computeBudget, P.associatedToken, P.system, P.token, P.dlmm]);
/** The DLMM program invokes itself to emit its events. */
export const METEORA_LIQUIDITY_INNER_PROGRAMS: readonly string[] = Object.freeze([P.token, P.system, P.associatedToken, P.dlmm]);
const u32 = (data: Uint8Array, at: number) => view(data).getUint32(at, true);
/** Human-readable decoding of every reviewed instruction; unknown instructions fail closed. */
export function summarizeMeteoraLiquidityInstructions(instructions: SolanaInstruction[]): { programId: string; name: string; args: unknown }[] {
  return instructions.map(ix => {
    const { programId, data } = ix, named = (name: string, args: unknown = {}) => ({ programId, name, args });
    if (programId === P.computeBudget && data[0] === 2 && data.length === 5) return named('set_compute_unit_limit', { units: u32(data, 1) });
    if (programId === P.computeBudget && data[0] === 3 && data.length === 9) return named('set_compute_unit_price', { microLamports: readU64(data, 1).toString() });
    if (programId === P.associatedToken && data.length === 1 && data[0] === 1) return named('create_idempotent', { account: ix.accounts[1]?.pubkey, mint: ix.accounts[3]?.pubkey });
    if (programId === P.system && data.length === 12 && data[0] === 2) return named('transfer', { to: ix.accounts[1]?.pubkey, lamports: readU64(data, 4).toString() });
    if (programId === P.token && data.length === 1 && data[0] === 17) return named('sync_native', { account: ix.accounts[0]?.pubkey });
    if (programId === P.token && data.length === 1 && data[0] === 9) return named('close_account', { account: ix.accounts[0]?.pubkey, destination: ix.accounts[1]?.pubkey });
    if (programId !== P.dlmm) return fail('ORCA_LIQUIDITY_UNEXPECTED_PROGRAM');
    const d = hex(data.slice(0, 8)), I = program.instructions;
    if (d === I.initializePosition2 && data.length === 16) return named('initialize_position2', { lowerBin: i32(data, 8), width: i32(data, 12) });
    if (d === I.addLiquidityByStrategy2 && data.length === 109 && data[40] === SPOT && data.slice(41).every(byte => byte === 0))
      return named('add_liquidity_by_strategy2', { amountX: readU64(data, 8).toString(), amountY: readU64(data, 16).toString(), activeBin: i32(data, 24), maxActiveBinSlippage: i32(data, 28),
        lowerBin: i32(data, 32), upperBin: i32(data, 36), strategy: 'SPOT' });
    if (d === I.removeLiquidityByRange2 && data.length === 22 && u32(data, 18) === 0) return named('remove_liquidity_by_range2', { lowerBin: i32(data, 8), upperBin: i32(data, 12), bps: readU16(data, 16) });
    if (d === I.claimFee2 && data.length === 20 && u32(data, 16) === 0) return named('claim_fee2', { lowerBin: i32(data, 8), upperBin: i32(data, 12) });
    if (d === I.closePosition2 && data.length === 8) return named('close_position2');
    return fail('METEORA_INSTRUCTION_UNSUPPORTED');
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Events: the program emits each one by invoking itself, so they are inner instructions and never log lines.
// ---------------------------------------------------------------------------------------------------------------
export type MeteoraLiquidityEvent = { kind: 'PositionCreated' | 'LiquidityAdded' | 'LiquidityRemoved' | 'FeesClaimed' | 'PositionClosed'; pool: string | null; position: string; owner: string;
  tokenA: string | null; tokenB: string | null };
export type SolanaInnerInstruction = { programId: string; data: Uint8Array };
/** Inner instructions as `simulateTransaction` (parsed) or `getTransaction` (indexes into `keys`) returns them; a known program's parsed form has no data. */
export function solanaInnerInstructions(value: unknown, keys: readonly string[]): SolanaInnerInstruction[] {
  // A node that recorded none answers null: that is no answer about what happened, never "nothing happened".
  if (!Array.isArray(value)) fail('SOLANA_RPC_INVALID');
  return (value as unknown[]).flatMap(group => {
    const list = solanaRecord(group, 'SOLANA_RPC_INVALID').instructions;
    if (!Array.isArray(list)) return fail('SOLANA_RPC_INVALID');
    return (list as unknown[]).map(item => {
      const ix = solanaRecord(item, 'SOLANA_RPC_INVALID');
      const programId = typeof ix.programId === 'string' ? ix.programId : Number.isSafeInteger(ix.programIdIndex) ? keys[ix.programIdIndex as number] : undefined;
      if (!programId) return fail('SOLANA_RPC_INVALID');
      return { programId, data: typeof ix.data === 'string' && ix.data ? base58Decode(ix.data, 2_048) : new Uint8Array() };
    });
  });
}
export function parseMeteoraLiquidityEvents(inner: readonly SolanaInnerInstruction[]): MeteoraLiquidityEvent[] {
  const E = program.events;
  return inner.flatMap((ix): MeteoraLiquidityEvent[] => {
    if (ix.programId !== P.dlmm) return [];
    if (hex(ix.data.slice(0, 8)) !== program.eventTag) return fail('METEORA_EVENT_INVALID');
    const d = hex(ix.data.slice(8, 16)), b = ix.data.slice(16), amounts = (at: number) => ({ tokenA: readU64(b, at).toString(), tokenB: readU64(b, at + 8).toString() });
    if (d === E.positionCreate && b.length === 96) return [{ kind: 'PositionCreated', pool: key(b, 0), position: key(b, 32), owner: key(b, 64), tokenA: null, tokenB: null }];
    if (d === E.positionClose && b.length === 64) return [{ kind: 'PositionClosed', pool: null, position: key(b, 0), owner: key(b, 32), tokenA: null, tokenB: null }];
    if ((d === E.addLiquidity || d === E.removeLiquidity) && b.length === 116)
      return [{ kind: d === E.addLiquidity ? 'LiquidityAdded' : 'LiquidityRemoved', pool: key(b, 0), owner: key(b, 32), position: key(b, 64), ...amounts(96) }];
    if (d === E.claimFee2 && b.length === 116) return [{ kind: 'FeesClaimed', pool: key(b, 0), position: key(b, 32), owner: key(b, 64), ...amounts(96) }];
    // claim_fee2 states one payment twice, in the event of the first version too: only the second is counted. A composition fee is what a deposit pays
    // when it changes the mix of the current bin; it stays inside the amounts of the deposit.
    return d === E.claimFee || d === E.compositionFee ? [] : fail('METEORA_EVENT_INVALID');
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Intent, simulation and Review.
// ---------------------------------------------------------------------------------------------------------------
export function meteoraLiquidityIntentProfile(workflow: SemanticWorkflow, owner: string): { intent: OrcaLiquidityIntent; profile: MeteoraLiquidityProfile; management: ConcentratedLiquidityManagement | null } {
  const nodes = workflow.nodes.filter(n => n.actionType === CONCENTRATED_LIQUIDITY_ACTION);
  if (nodes.length !== 1 || workflow.nodes.some(n => n !== nodes[0] && !n.actionType.startsWith('mock-'))) fail('SOLANA_LIQUIDITY_ISOLATED_ONLY');
  let f: ReturnType<typeof readConcentratedLiquidity>, management: ConcentratedLiquidityManagement | null;
  try { const read = readConcentratedLiquidityManagement(nodes[0]!); management = read.management; f = readConcentratedLiquidity(read.node); }
  catch { return fail('SOLANA_LIQUIDITY_DECLARATION_INVALID'); }
  const profile = requireMeteoraLiquidityProfile(f.chain), { token0, token1 } = profile;
  if (f.protocols.join() !== profile.protocol) fail('SOLANA_LIQUIDITY_PROVIDER_UNSUPPORTED');
  if (f.token0.address !== token0.mint || f.token1.address !== token1.mint || f.token0.decimals !== token0.decimals || f.token1.decimals !== token1.decimals) fail('SOLANA_MINT_UNSUPPORTED');
  if (f.feeTier !== profile.feeTier) fail('SOLANA_LIQUIDITY_POOL_UNSUPPORTED');
  if (f.tickLower < profile.minTick || f.tickUpper > profile.maxTick || meteoraBinCount(f.tickLower, f.tickUpper) > profile.maximumBins) fail('SOLANA_LIQUIDITY_RANGE_INVALID');
  if (f.slippageBps === null || f.slippageBps < 1 || f.slippageBps > profile.maximumSlippageBps) fail('SOLANA_SLIPPAGE_OUT_OF_RANGE');
  if (BigInt(f.amount0Max) > BigInt(token0.maximumAmount) || BigInt(f.amount1Max) > BigInt(token1.maximumAmount)) fail('AMOUNT_OUT_OF_RANGE');
  if (f.recipient !== null) fail('SOLANA_LIQUIDITY_DECLARATION_INVALID');
  return { profile, management, intent: { nodeId: nodes[0]!.nodeId, owner: solanaAddress(owner), amount0Max: f.amount0Max, amount1Max: f.amount1Max, amount0Min: f.amount0Min,
    amount1Min: f.amount1Min, tickLower: f.tickLower, tickUpper: f.tickUpper, slippageBps: f.slippageBps!, feeTier: f.feeTier } };
}
export type MeteoraLiquidityBalances = { slot: number; ownerLamports: string; tokenA: string | null; tokenB: string | null; tokenBLamports: string; positionLamports: string; vaultA: string; vaultB: string;
  position: { liquidity: string; tickLower: number; tickUpper: number; feeOwedA: string; feeOwedB: string } | null };
export type MeteoraLiquidityEffects = { events: MeteoraLiquidityEvent[]; depositedA: string; depositedB: string; withdrawnPrincipalA: string; withdrawnPrincipalB: string; collectedFeesA: string;
  collectedFeesB: string; rentPaidLamports: string; rentRefundedLamports: string; feeLamports: string; createdAccounts: string[]; closedAccounts: string[]; residualTokenA: string; residualTokenB: string };
export type MeteoraLiquiditySimulation = MeteoraLiquidityEffects & { slot: number; unitsConsumed: number; logs: string[]; pre: MeteoraLiquidityBalances; post: MeteoraLiquidityBalances };
/** Field for field the Orca Review's shape, so one service, store, panel and wallet hand-off serve both; `format`, `provider` and `program` say which it is. */
export type MeteoraLiquidityReview = OrcaLiquidityArtifacts & {
  format: 'flofi.meteora-liquidity-review.v1'; operation: OrcaLiquidityOperation; provider: 'Meteora DLMM'; workflow: SemanticWorkflow; nodeId: string; chain: string; cluster: 'mainnet-beta';
  genesisHash: string; owner: string; program: string; token0: { symbol: string; mint: string; decimals: number }; token1: { symbol: string; mint: string; decimals: number };
  intent: OrcaLiquidityIntent; partBps: number | null;
  pool: { address: string; tickSpacing: number; binStep: number; feeRate: number; tickCurrentIndex: number; slot: number; price: string };
  range: { tickLower: number; tickUpper: number; lowerPrice: string; upperPrice: string; state: OrcaRangeState };
  operationPlan: MeteoraLiquidityPlan; expected: { liquidity: string; amountA: string; amountB: string; positionLiquidityAfter: string };
  accounts: MeteoraLiquidityAccounts & { vaultA: string; vaultB: string; mayBeCreated: string[] };
  signers: string[]; programs: string[]; instructionSummary: { programId: string; name: string; args: unknown }[]; blockhash: string; lastValidBlockHeight: number; computeUnitLimit: number;
  estimatedFeeLamports: string; /** The most network fee this Review authorizes (`OrcaLiquidityReview.maximumFeeLamports`). Absent on Reviews made before it. */ maximumFeeLamports?: string;
  estimatedRentLamports: string; ownerBalances: { lamports: string; tokenA: string | null; tokenB: string | null };
  message: string; messageHash: string; unsignedTransaction: string; simulationResult: MeteoraLiquiditySimulation; observedAt: string; expiresAt: string; commitment: string };

const live = (a: RawSolanaAccount | undefined) => a && !(a.lamports === 0n && a.data.length === 0) ? a : null;
function tokenAmount(a: RawSolanaAccount | undefined, owner: string, mint: string, code: string): string | null {
  const account = live(a);
  if (!account) return null;
  if (account.owner !== P.token || account.data.length !== 165) fail(code);
  const token = decodeTokenAccount(account.data);
  if (token.owner !== owner || token.mint !== mint) fail(code);
  return token.amount.toString();
}
const balanceKeys = (a: MeteoraLiquidityAccounts, profile: MeteoraLiquidityProfile) => [a.owner, a.ownerTokenA, a.ownerTokenB, a.position, profile.pool.tokenVaultA, profile.pool.tokenVaultB, ...a.binArrays];
function readBalances(slot: number, a: MeteoraLiquidityAccounts, accounts: RawSolanaAccount[], profile: MeteoraLiquidityProfile): { balances: MeteoraLiquidityBalances; position: MeteoraPosition | null; bins: MeteoraBins } {
  const [owner, tokenA, tokenB, positionAccount, vaultA, vaultB, ...arrays] = accounts, POOL = profile.pool, held = live(positionAccount);
  const bins = meteoraBinsOf(arrays, POOL.address), position = held && held.owner === P.dlmm ? decodeMeteoraPosition(a.position, held.data) : null;
  const inside = position && position.tickLower >= meteoraFirstBin(bins) ? meteoraPositionAmounts(position, bins) : null;
  return { position, bins, balances: { slot, ownerLamports: (owner?.lamports ?? 0n).toString(), tokenA: tokenAmount(tokenA, a.owner, POOL.tokenMintA, 'SOLANA_TOKEN_ACCOUNT_MISMATCH'),
    tokenB: tokenAmount(tokenB, a.owner, POOL.tokenMintB, 'SOLANA_TOKEN_ACCOUNT_MISMATCH'), tokenBLamports: (live(tokenB)?.lamports ?? 0n).toString(), positionLamports: (held?.lamports ?? 0n).toString(),
    vaultA: tokenAmount(vaultA, POOL.address, POOL.tokenMintA, 'METEORA_POOL_MISMATCH') ?? fail('METEORA_POOL_MISMATCH'), vaultB: tokenAmount(vaultB, POOL.address, POOL.tokenMintB, 'METEORA_POOL_MISMATCH') ?? fail('METEORA_POOL_MISMATCH'),
    position: position && { liquidity: position.liquidity, tickLower: position.tickLower, tickUpper: position.tickUpper, feeOwedA: (inside?.feeX ?? 0n).toString(), feeOwedB: (inside?.feeY ?? 0n).toString() } } };
}
const meteoraFirstBin = (bins: MeteoraBins) => { for (const bin of bins.keys()) return bin; return Infinity; };
/** The program's own refusals an owner can act on; any other failure stays the engine's general code. */
const PROGRAM_REFUSALS: Readonly<Record<number, string>> = Object.freeze({ 6004: 'METEORA_PRICE_MOVED', 6042: 'METEORA_POOL_DISABLED', 6055: 'METEORA_POSITION_LOCKED', 6068: 'METEORA_AMOUNT_TOO_SMALL_FOR_RANGE' });
async function simulateMessage(rpc: SolanaRpc, message: Uint8Array, signers: number, addresses: string[]) {
  const tx = toBase64(serializeSignedTransaction(new Array<null>(signers).fill(null), message));
  const value = rpcContextValue(await rpc('simulateTransaction', [tx, { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: false, commitment: 'confirmed', innerInstructions: true,
    accounts: { encoding: 'base64', addresses } }]));
  const logs = (Array.isArray(value.logs) ? (value.logs as unknown[]).filter((l): l is string => typeof l === 'string') : []).slice(-60).map(l => l.slice(0, 300));
  if (value.err !== null) {
    const custom = /"Custom":(\d+)/.exec(JSON.stringify(value.err)), named = custom ? PROGRAM_REFUSALS[Number(custom[1])] : undefined;
    fail(named ?? 'ORCA_LIQUIDITY_SIMULATION_FAILED', { err: value.err, logs });
  }
  if (!Number.isSafeInteger(value.unitsConsumed) || (value.unitsConsumed as number) <= 0 || !Array.isArray(value.accounts) || value.accounts.length !== addresses.length) fail('ORCA_LIQUIDITY_SIMULATION_INVALID');
  const inner = solanaInnerInstructions(value.innerInstructions, parseMessageV0(message).staticKeys);
  return { unitsConsumed: value.unitsConsumed as number, logs, inner, accounts: (value.accounts as unknown[]).map(decodeRpcAccount) };
}
const feeOf = (signers: number, units: number, price: string) => BigInt(program.baseFeeLamports) * BigInt(signers) + (BigInt(units) * BigInt(price) + 999_999n) / 1_000_000n;
/** The fee ceiling of a Review: the reviewed price at the profile's compute limit, which the first simulation proves the wallet can pay. The same rule as an Orca Review. */
const maximumFeeOf = (signers: number, profile: MeteoraLiquidityProfile) => feeOf(signers, profile.maximumComputeUnits, profile.computeUnitPriceMicroLamports);

/**
 * Read-only: verify cluster, pool, bin arrays, owner accounts and (for everything but OPEN) the owner's position; plan the operation; compile and
 * simulate the exact message; build the frozen v1 artifact chain. `positionMint` is the client-generated account address for OPEN.
 */
export async function simulateMeteoraLiquidity(workflow: SemanticWorkflow, ownerInput: string, request: OrcaLiquidityRequest, rpc: SolanaRpc, now = Date.now()): Promise<MeteoraLiquidityReview> {
  // Somebody else's trade between the read and the simulation moves the pool's reserves too, and the two are then of different moments. Both are made again; what really does not add up never does.
  for (let attempt = 1; ; attempt++) {
    try { return await simulateOnce(workflow, ownerInput, request, rpc, now); }
    catch (cause) { if (attempt === 3 || !(cause instanceof Error) || cause.message !== 'ORCA_LIQUIDITY_BALANCE_MISMATCH') throw cause; }
  }
}
async function simulateOnce(workflow: SemanticWorkflow, ownerInput: string, request: OrcaLiquidityRequest, rpc: SolanaRpc, now: number): Promise<MeteoraLiquidityReview> {
  const { intent, profile, management } = meteoraLiquidityIntentProfile(workflow, ownerInput), owner = intent.owner, operation = request.operation, POOL = profile.pool;
  if (!['OPEN', 'DECREASE_PARTIAL', 'EXIT', 'COLLECT'].includes(operation)) fail('ORCA_LIQUIDITY_OPERATION_INVALID');
  if (management) {
    const named = management.operation === 'COLLECT' ? 'COLLECT' : management.operation === 'DECREASE' ? 'DECREASE_PARTIAL' : management.close ? 'EXIT' : null;
    if (operation === 'OPEN') fail('ORCA_LIQUIDITY_WORKFLOW_MANAGES_POSITION');
    if (named !== operation || management.positionId !== request.positionMint || operation === 'DECREASE_PARTIAL' && management.partBps !== request.partBps) fail('ORCA_POSITION_REQUEST_MISMATCH');
  }
  const address = solanaAddress(request.positionMint);
  if (address === owner || ([P.dlmm, P.system, POOL.address, POOL.tokenMintA, POOL.tokenMintB] as string[]).includes(address)) fail('ORCA_POSITION_MINT_INVALID');
  const partBps = operation === 'DECREASE_PARTIAL' ? request.partBps ?? fail('ORCA_LIQUIDITY_PART_INVALID') : null;
  if (partBps !== null && (!Number.isSafeInteger(partBps) || partBps < 1 || partBps > 9_999) || operation !== 'DECREASE_PARTIAL' && request.partBps !== undefined && request.partBps !== null) fail('ORCA_LIQUIDITY_PART_INVALID');
  await verifySolanaCluster(rpc, profile.genesisHash);
  const observedAt = new Date(now).toISOString(), accounts = meteoraLiquidityAccounts(owner, address, intent.tickLower, intent.tickUpper, profile), addresses = balanceKeys(accounts, profile);
  // One read, so the pool's current bin and the bins' reserves are of the same slot.
  const { slot, accounts: read } = await readSolanaAccounts(rpc, [POOL.address, ...addresses]);
  const pool = poolOf(read[0] ?? null, slot, profile), first = readBalances(slot, accounts, read.slice(1), profile), pre = first.balances, active = pool.activeBin;
  if (pre.tokenA !== null) fail('ORCA_LIQUIDITY_WRAPPED_SOL_ACCOUNT_PRESENT');
  const slippageBins = Math.floor(intent.slippageBps / POOL.binStep), base = { tickLower: intent.tickLower, tickUpper: intent.tickUpper, activeBin: active, maxActiveBinSlippage: 0 };
  let plan: MeteoraLiquidityPlan, outlook: { liquidity: string; amountA: bigint; amountB: bigint };
  if (operation === 'OPEN') {
    if (pool.status !== 0) fail('METEORA_POOL_DISABLED');
    if (live(read[4])) fail('ORCA_POSITION_MINT_IN_USE');
    // SOL can only enter above the current price and USDC at it or below: a side the range does not have is not asked for.
    const amountA = intent.tickUpper > active ? BigInt(intent.amount0Max) : 0n, amountB = intent.tickLower <= active ? BigInt(intent.amount1Max) : 0n;
    if (amountA === 0n && amountB === 0n) fail('ORCA_LIQUIDITY_ZERO');
    if (BigInt(pre.tokenB ?? '0') < amountB) fail(`ORCA_LIQUIDITY_INSUFFICIENT_${profile.token1.symbol.toUpperCase()}`);
    const [positionRent, tokenRent] = await Promise.all([POSITION_BASE, 165].map(async size => solanaRpcU64(await rpc('getMinimumBalanceForRentExemption', [size]))));
    if (BigInt(pre.ownerLamports) < amountA + positionRent! + tokenRent! * (pre.tokenB === null ? 2n : 1n) + maximumFeeOf(2, profile)) fail('ORCA_LIQUIDITY_INSUFFICIENT_SOL');
    plan = { ...base, operation, liquidityDelta: '0', tokenA: amountA.toString(), tokenB: amountB.toString(), wrapLamports: amountA.toString(), decrease: false, close: false, removeBps: 0, maxActiveBinSlippage: slippageBins };
    outlook = { liquidity: '0', amountA, amountB };
  } else {
    const position = verifyMeteoraPosition(owner, address, read[4] ?? null, profile);
    if (position.tickLower !== intent.tickLower || position.tickUpper !== intent.tickUpper) fail('ORCA_POSITION_RANGE_MISMATCH');
    const empty = position.liquidity === '0', removeBps = operation === 'COLLECT' || empty ? 0 : operation === 'EXIT' ? 10_000 : partBps!;
    if (operation === 'DECREASE_PARTIAL' && empty) fail('ORCA_POSITION_EMPTY');
    const out = meteoraPositionAmounts(position, first.bins, removeBps), delta = position.bins.reduce((sum, own) => sum + own.share * BigInt(removeBps) / 10_000n, 0n);
    if (operation === 'DECREASE_PARTIAL' && delta === 0n) fail('ORCA_LIQUIDITY_PART_INVALID');
    // No minimum exists in the program's withdrawal, so none is claimed: the plan's bounds are zero and the Review says so.
    plan = { ...base, operation, liquidityDelta: delta.toString(), tokenA: '0', tokenB: '0', wrapLamports: '0', decrease: removeBps > 0, close: operation === 'EXIT', removeBps };
    outlook = { liquidity: delta.toString(), amountA: out.amountX, amountB: out.amountY };
  }
  const signers = operation === 'OPEN' ? [owner, address] : [owner];
  const latest = rpcContextValue(await rpc('getLatestBlockhash', [{ commitment: 'confirmed' }])), blockhash = solanaAddress(latest.blockhash), lastValidBlockHeight = latest.lastValidBlockHeight;
  if (!Number.isSafeInteger(lastValidBlockHeight)) fail('SOLANA_RPC_INVALID');
  const build = (units: number) => {
    const instructions = meteoraLiquidityInstructions(accounts, plan, units, profile), compiled = compileMessageV0(owner, instructions, blockhash, {});
    if (compiled.header[0] !== signers.length || signers.some((s, i) => compiled.staticKeys[i] !== s)) fail('ORCA_LIQUIDITY_UNEXPECTED_SIGNER');
    const bytes = serializeMessageV0(compiled);
    if (bytes.length > 1_232 - 1 - 64 * signers.length) fail('SOLANA_TRANSACTION_TOO_LARGE');
    return { instructions, bytes };
  };
  const probe = await simulateMessage(rpc, build(profile.maximumComputeUnits).bytes, signers.length, addresses);
  const units = Math.min(profile.maximumComputeUnits, Math.ceil(probe.unitsConsumed * 1.2) + 10_000), final = build(units);
  assertLiquidityMessageRoundTrip(final.bytes, final.instructions, signers);
  const instructionSummary = summarizeMeteoraLiquidityInstructions(final.instructions), simulated = await simulateMessage(rpc, final.bytes, signers.length, addresses);
  const second = readBalances(slot, accounts, simulated.accounts, profile), post = second.balances, fee = feeOf(signers.length, units, profile.computeUnitPriceMicroLamports), maximumFee = maximumFeeOf(signers.length, profile);
  const result = assessMeteoraLiquidityEffects({ operation, plan, accounts, pre, post, events: parseMeteoraLiquidityEvents(simulated.inner), feeLamports: fee, owner, profile });
  // FloFi's own math against the program's answer. Trades between the read and the simulation change the mix of the two tokens, so they are compared by worth.
  const kept = operation === 'OPEN' ? second.position ? meteoraPositionAmounts(second.position, second.bins) : fail('ORCA_POSITION_STATE_MISMATCH') : null;
  const said = kept ? worth(kept.amountX, kept.amountY, active, POOL.binStep) : worth(BigInt(result.withdrawnPrincipalA), BigInt(result.withdrawnPrincipalB), active, POOL.binStep);
  const own = kept ? worth(BigInt(result.depositedA), BigInt(result.depositedB), active, POOL.binStep) : worth(outlook.amountA, outlook.amountB, active, POOL.binStep);
  const apart = said > own ? said - own : own - said;
  if (apart * 10_000n > own * BigInt(Math.max(intent.slippageBps, POOL.binStep)) + 200_000n) fail('ORCA_LIQUIDITY_MATH_MISMATCH');
  if (operation === 'COLLECT' && result.collectedFeesA === '0' && result.collectedFeesB === '0') fail('ORCA_POSITION_NOTHING_TO_COLLECT');
  const entered = operation === 'OPEN', expected = { liquidity: entered ? post.position!.liquidity : plan.liquidityDelta, amountA: entered ? result.depositedA : result.withdrawnPrincipalA,
    amountB: entered ? result.depositedB : result.withdrawnPrincipalB, positionLiquidityAfter: post.position?.liquidity ?? '0' };
  if (entered && (BigInt(result.depositedA) < BigInt(intent.amount0Min) || BigInt(result.depositedB) < BigInt(intent.amount1Min))) fail('ORCA_LIQUIDITY_BELOW_MINIMUM');
  const rent = BigInt(result.rentPaidLamports), expiresAt = new Date(now + profile.reviewTtlSeconds * 1000).toISOString(), message = toBase64(final.bytes), messageHash = sha256Hex(final.bytes);
  const token = (t: MeteoraLiquidityProfile['token0']) => ({ symbol: t.symbol, mint: t.mint, decimals: t.decimals });
  const range = { tickLower: intent.tickLower, tickUpper: intent.tickUpper, lowerPrice: meteoraPriceOfBin(intent.tickLower, profile), upperPrice: meteoraPriceOfBin(intent.tickUpper, profile), state: rangeState(active, intent.tickLower, intent.tickUpper) };
  const poolView = { address: pool.address, tickSpacing: POOL.tickSpacing, binStep: pool.binStep, feeRate: pool.feeRate, tickCurrentIndex: active, slot: pool.slot, price: meteoraPriceOfBin(active, profile) };
  const amount = (a: string, b: string) => ({ a, b });
  const artifacts = buildOrcaLiquidityArtifacts({ workflow, intent, operation, plan, pool: poolView, messageHash, observedAt, expiresAt, lastValidBlockHeight: lastValidBlockHeight as number,
    maximumNetworkCostLamports: maximumFee + rent, positionMint: address, profile, engine: { prefix: 'meteora-liquidity', program: P.dlmm, functionIds: instructionSummary.filter(i => i.programId === P.dlmm).map(i => i.name.replaceAll('_', '-')),
      withdrawn: amount(expected.amountA, expected.amountB) }, ...operation === 'COLLECT' ? { collectedFees: amount(result.collectedFeesA, result.collectedFeesB) } : {} });
  const review: Omit<MeteoraLiquidityReview, 'commitment'> = { format: 'flofi.meteora-liquidity-review.v1', operation, provider: 'Meteora DLMM', workflow, nodeId: intent.nodeId, chain: profile.chain,
    cluster: profile.cluster, genesisHash: profile.genesisHash, owner, program: P.dlmm, token0: token(profile.token0), token1: token(profile.token1), intent, partBps, pool: poolView, range, operationPlan: plan, expected,
    accounts: { ...accounts, vaultA: POOL.tokenVaultA, vaultB: POOL.tokenVaultB, mayBeCreated: [accounts.ownerTokenA, ...pre.tokenB === null ? [accounts.ownerTokenB] : [], ...entered ? [address] : []] },
    signers, programs: [...new Set(final.instructions.map(ix => ix.programId))], instructionSummary, blockhash, lastValidBlockHeight: lastValidBlockHeight as number, computeUnitLimit: units,
    estimatedFeeLamports: fee.toString(), maximumFeeLamports: maximumFee.toString(), estimatedRentLamports: rent.toString(), ownerBalances: { lamports: pre.ownerLamports, tokenA: pre.tokenA, tokenB: pre.tokenB }, message, messageHash,
    unsignedTransaction: toBase64(serializeSignedTransaction(new Array<null>(signers.length).fill(null), final.bytes)),
    simulationResult: { slot, unitsConsumed: simulated.unitsConsumed, logs: simulated.logs, pre, post, ...result }, observedAt, expiresAt, ...artifacts };
  return { ...review, commitment: solanaSwapHash(review) };
}

/**
 * Shared effect assessment for simulation post-states and finalized transactions. Principal and fees each have their own event and never stand for one
 * another; together they must equal what left the pool's reserves and what reached the owner.
 */
export function assessMeteoraLiquidityEffects(input: { operation: OrcaLiquidityOperation; plan: MeteoraLiquidityPlan; accounts: MeteoraLiquidityAccounts; pre: MeteoraLiquidityBalances;
  post: MeteoraLiquidityBalances; events: MeteoraLiquidityEvent[]; feeLamports: bigint; owner: string; profile: MeteoraLiquidityProfile; positionState?: boolean }): MeteoraLiquidityEffects {
  const { operation, plan, accounts: a, pre, post, events } = input, POOL = input.profile.pool, open = operation === 'OPEN';
  if (plan.operation !== operation) fail('ORCA_LIQUIDITY_PLAN_MISMATCH');
  if (events.some(e => e.position !== a.position || e.owner !== input.owner || e.pool !== null && e.pool !== POOL.address)) fail('ORCA_LIQUIDITY_EVENT_MISMATCH');
  const count = (kind: MeteoraLiquidityEvent['kind']) => events.filter(e => e.kind === kind).length;
  // The program emits a claim only when there is a fee to pay, so its absence is a claim of zero.
  if (count('PositionCreated') !== (open ? 1 : 0) || count('LiquidityAdded') !== (open ? 1 : 0) || count('LiquidityRemoved') !== (plan.decrease ? 1 : 0) ||
      count('PositionClosed') !== (plan.close ? 1 : 0) || count('FeesClaimed') > (open ? 0 : 1)) fail('ORCA_LIQUIDITY_EVENT_MISMATCH');
  const said = (kind: MeteoraLiquidityEvent['kind']): [bigint, bigint] => { const e = events.find(x => x.kind === kind); return [BigInt(e?.tokenA ?? '0'), BigInt(e?.tokenB ?? '0')]; };
  const [depositedA, depositedB] = said('LiquidityAdded'), [principalA, principalB] = said('LiquidityRemoved'), [feesA, feesB] = said('FeesClaimed');
  if (post.tokenA !== null) fail('ORCA_LIQUIDITY_WRAPPED_SOL_NOT_CLOSED');
  const delta = (after: string | null, before: string | null) => BigInt(after ?? '0') - BigInt(before ?? '0');
  const createdB = pre.tokenB === null && post.tokenB !== null ? BigInt(post.tokenBLamports) : 0n, positionRent = open ? BigInt(post.positionLamports) : 0n;
  const rentPaid = createdB + positionRent, rentRefunded = plan.close ? BigInt(pre.positionLamports) : 0n;
  if (delta(post.vaultA, pre.vaultA) !== depositedA - principalA - feesA || delta(post.vaultB, pre.vaultB) !== depositedB - principalB - feesB ||
      delta(post.tokenB, pre.tokenB) !== principalB + feesB - depositedB ||
      delta(post.ownerLamports, pre.ownerLamports) !== principalA + feesA + rentRefunded - depositedA - rentPaid - input.feeLamports) fail('ORCA_LIQUIDITY_BALANCE_MISMATCH');
  if (open && (depositedA > BigInt(plan.tokenA) || depositedB > BigInt(plan.tokenB))) fail('ORCA_LIQUIDITY_TOKEN_MAX_EXCEEDED');
  // An amount below one unit for each price of the range enters as nothing: the position would be empty and only cost its rent.
  if (open && depositedA === 0n && depositedB === 0n) fail('METEORA_AMOUNT_TOO_SMALL_FOR_RANGE');
  if (open && positionRent === 0n) fail('ORCA_POSITION_STATE_MISMATCH');
  if (plan.close && (post.position || BigInt(post.positionLamports) !== 0n)) fail('ORCA_POSITION_NOT_CLOSED');
  if (!plan.close && input.positionState !== false) {
    const after = post.position ?? fail('ORCA_POSITION_STATE_MISMATCH');
    if (after.tickLower !== plan.tickLower || after.tickUpper !== plan.tickUpper) fail('ORCA_POSITION_STATE_MISMATCH');
    if (open ? after.liquidity === '0' : BigInt(after.liquidity) !== BigInt(pre.position?.liquidity ?? '0') - BigInt(plan.liquidityDelta) || after.feeOwedA !== '0' || after.feeOwedB !== '0') fail('ORCA_POSITION_STATE_MISMATCH');
  }
  return { events, depositedA: depositedA.toString(), depositedB: depositedB.toString(), withdrawnPrincipalA: principalA.toString(), withdrawnPrincipalB: principalB.toString(), collectedFeesA: feesA.toString(),
    collectedFeesB: feesB.toString(), rentPaidLamports: rentPaid.toString(), rentRefundedLamports: rentRefunded.toString(), feeLamports: input.feeLamports.toString(),
    createdAccounts: [...createdB ? [a.ownerTokenB] : [], ...open ? [a.position] : []], closedAccounts: plan.close ? [a.position] : [],
    residualTokenA: open ? (BigInt(plan.wrapLamports) - depositedA).toString() : '0', residualTokenB: open ? (BigInt(pre.tokenB ?? '0') - depositedB).toString() : post.tokenB ?? '0' };
}
/** Review/Execute guard: the same conditions as an Orca Review, over this engine's instructions. */
export function assertMeteoraLiquidityReview(review: MeteoraLiquidityReview, workflow: SemanticWorkflow, owner: string, blockHeight: number, now = Date.now()): void {
  const { commitment, ...content } = review, profile = meteoraLiquidityProfile(review.chain);
  if (review.format !== 'flofi.meteora-liquidity-review.v1' || !profile || review.cluster !== profile.cluster || review.genesisHash !== profile.genesisHash || review.program !== P.dlmm || solanaSwapHash(content) !== commitment)
    fail('ORCA_LIQUIDITY_AUTHORIZATION_INVALID');
  if (solanaSwapArtifactHash('semantic-workflow', workflow) !== review.manifest.semanticWorkflowHash) fail('ORCA_LIQUIDITY_SEMANTIC_REVISION_CHANGED');
  if (owner !== review.owner) fail('ORCA_LIQUIDITY_WRONG_OWNER');
  if (now >= Date.parse(review.expiresAt) || now < Date.parse(review.observedAt) || !Number.isSafeInteger(blockHeight) || blockHeight >= review.lastValidBlockHeight - 20) fail('ORCA_LIQUIDITY_REVIEW_STALE');
  if (review.maximumFeeLamports !== undefined && review.maximumFeeLamports !== maximumFeeOf(review.signers.length, profile!).toString()) fail('ORCA_LIQUIDITY_AUTHORIZATION_INVALID');
  const { intent } = meteoraLiquidityIntentProfile(workflow, owner);
  if (JSON.stringify(intent) !== JSON.stringify(review.intent)) fail('ORCA_LIQUIDITY_SEMANTIC_REVISION_CHANGED');
  const bytes = fromBase64(review.message), step = review.plan.segments[0]?.steps[0], signers = review.operation === 'OPEN' ? [review.owner, review.accounts.position] : [review.owner];
  const accounts = meteoraLiquidityAccounts(review.owner, review.accounts.position, intent.tickLower, intent.tickUpper, profile!);
  if (sha256Hex(bytes) !== review.messageHash || step?.executionKind !== 'DIRECT_TRANSACTION' || step.payloadHash !== review.messageHash || review.operationPlan.operation !== review.operation ||
      toBase64(serializeSignedTransaction(new Array<null>(review.signers.length).fill(null), bytes)) !== review.unsignedTransaction || JSON.stringify(review.signers) !== JSON.stringify(signers) ||
      review.accounts.positionMint !== review.accounts.position || (Object.keys(accounts) as (keyof MeteoraLiquidityAccounts)[]).some(name => JSON.stringify(accounts[name]) !== JSON.stringify(review.accounts[name])))
    fail('ORCA_LIQUIDITY_TRANSACTION_CHANGED');
  try { assertLiquidityMessageRoundTrip(bytes, meteoraLiquidityInstructions(accounts, review.operationPlan, review.computeUnitLimit, profile!), signers); } catch { fail('ORCA_LIQUIDITY_TRANSACTION_CHANGED'); }
  if (parseMessageV0(bytes).blockhash !== review.blockhash) fail('ORCA_LIQUIDITY_TRANSACTION_CHANGED');
}
/** Pool price for the authoring helper (read-only), with a band one position can hold. */
export async function readMeteoraLiquidityPrice(rpc: SolanaRpc, profile: MeteoraLiquidityProfile) {
  await verifySolanaCluster(rpc, profile.genesisHash);
  const pool = await readMeteoraPool(rpc, profile), band = meteoraWidestRange(pool.activeBin, profile);
  return { pool: pool.address, slot: pool.slot, tickCurrentIndex: pool.activeBin, tickSpacing: profile.pool.tickSpacing, price: meteoraPriceOfBin(pool.activeBin, profile),
    lowerPrice: meteoraPriceOfBin(band.tickLower, profile), upperPrice: meteoraPriceOfBin(band.tickUpper, profile), ...band };
}
/** The same node service, never answering from a slot before this one. */
const notBefore = (rpc: SolanaRpc, slot: number): SolanaRpc => ((method: string, params: readonly unknown[]) => rpc(method, [params[0], { ...params[1] as object, minContextSlot: slot }])) as SolanaRpc;
/** Read the owner's position (read-only), for Inspect and recovery, in the same form as an Orca one. */
export async function inspectMeteoraPosition(rpc: SolanaRpc, owner: string, address: string, profile: MeteoraLiquidityProfile) {
  await verifySolanaCluster(rpc, profile.genesisHash);
  const { slot, accounts } = await readSolanaAccounts(rpc, [solanaAddress(address)]);
  if (!accounts[0]) return { slot, exists: false as const, position: null };
  const position = verifyMeteoraPosition(solanaAddress(owner), address, accounts[0], profile);
  const read = await readSolanaAccounts(notBefore(rpc, slot), meteoraBinArrays(profile.pool.address, position.tickLower, position.tickUpper));
  const amounts = meteoraPositionAmounts(position, meteoraBinsOf(read.accounts, profile.pool.address));
  return { slot, exists: true as const, position: { liquidity: position.liquidity, tickLowerIndex: position.tickLower, tickUpperIndex: position.tickUpper, feeOwedA: amounts.feeX.toString(), feeOwedB: amounts.feeY.toString() } };
}
/**
 * Every DLMM position of `owner` in the profile's pool, with its bins, which are never read from a slot before the positions'. `getProgramAccounts` is filtered by discriminator, pool
 * and owner; a node that refuses it makes the read fail, so an unread wallet is never shown as an empty one.
 */
export async function readMeteoraPositions(rpc: SolanaRpc, ownerInput: string, profile: MeteoraLiquidityProfile, limit = 20) {
  const owner = solanaAddress(ownerInput), listed = await rpc('getProgramAccounts', meteoraPositionsQuery(owner, profile));
  if (!Array.isArray(listed)) return fail('SOLANA_RPC_INVALID');
  const addresses = (listed as unknown[]).map(item => solanaAddress(solanaRecord(item, 'SOLANA_RPC_INVALID').pubkey)).sort(), shown = addresses.slice(0, limit);
  const first = await readSolanaAccounts(rpc, [profile.pool.address, ...shown]), pool = decodeMeteoraPool(profile.pool.address, (first.accounts[0] ?? fail('METEORA_POOL_MISMATCH')).data, first.slot, profile);
  const positions = shown.flatMap((address, i) => { const account = first.accounts[i + 1]; return account && account.owner === P.dlmm ? [decodeMeteoraPosition(address, account.data)] : []; });
  const arrays = [...new Set(positions.flatMap(p => meteoraBinArrays(profile.pool.address, p.tickLower, p.tickUpper)))];
  const bins = new Map<number, Bin>();
  for (let i = 0; i < arrays.length; i += 50) for (const [bin, value] of meteoraBinsOf((await readSolanaAccounts(notBefore(rpc, first.slot), arrays.slice(i, i + 50))).accounts, profile.pool.address)) bins.set(bin, value);
  return { slot: first.slot, pool, positions: positions.map(position => ({ position, amounts: meteoraPositionAmounts(position, bins), refusal: pool.rewardMints.length ? 'METEORA_POOL_REWARDS_UNSUPPORTED' : meteoraPositionRefusal(position, owner, profile),
    state: rangeState(pool.activeBin, position.tickLower, position.tickUpper) })), omitted: addresses.length - shown.length };
}
/** The one program scan this engine makes; the transport allows exactly this form. */
export const meteoraPositionsQuery = (owner: string, profile: MeteoraLiquidityProfile) => [P.dlmm, { encoding: 'base64', commitment: 'confirmed', dataSlice: { offset: 0, length: 0 }, filters: [
  { memcmp: { offset: 0, bytes: base58Encode(Uint8Array.from(Buffer.from(profile.positionDiscriminator, 'hex'))) } }, { memcmp: { offset: 8, bytes: profile.pool.address } }, { memcmp: { offset: 40, bytes: owner } }] }] as const;
