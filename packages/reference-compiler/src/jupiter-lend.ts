// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the Jupiter Lend adapter (`jupiter.lend`) with its two products that are never mixed.
 *
 *   EARN   FloFi-encoded from the official IDL: `lending.deposit(assets)` (17 accounts), `lending.withdraw(amount)` and
 *          `lending.redeem(shares)` (18 accounts; the claim slot is the Liquidity `user_claim` PDA, as the official SDK and API pass it;
 *          a full exit redeems the exact share balance). jlToken shares are never collateral, have no debt and no risk metric.
 *   VAULT  T1 Borrow vaults (one collateral, one debt, a position NFT). The official Jupiter Lend API builds `init_position?` + `operate`
 *          (the tick/branch accounts need the live tick math); FloFi never trusts it: `inspectJupiterLendOperate` allowlists programs and
 *          discriminators, decodes `new_col`/`new_debt` (i128, `i128::MIN` = full) against the intent, re-derives every deterministic PDA,
 *          proves each tick/branch account is a vaults-program PDA of this vault (from chain state or the helper that creates it), and
 *          binds the oracle, its sources and the lookup table to VaultConfig/Oracle/VaultMetadata as read from the chain.
 *
 * FloFi then adds the compute budget, the owner's ATAs and the wSOL wrap/unwrap, compiles the exact v0 message, probes compute, runs the
 * final `simulateTransaction` with post-states and proves the economic effect from the Liquidity vault token accounts, the owner's token
 * accounts and lamports, and the decoded post-state position. Prices are the vault oracle's `get_exchange_rate_operate`, read by a read-only
 * simulation. Nothing here signs or sends.
 *
 * Math (bigint, ported from the official @jup-ag/lend-read 0.0.14, read as data only; verified diff=0 against program simulations in the
 * research): liquidity exchange prices to now, the jlToken price with rewards at 1e14 precision (not the @jup-ag/lend 1.0.0 1e12 term),
 * vault exchange prices with additive magnifiers, `getRatioAtTick`/`getTickAtRatio`, the expanding withdrawal limit and debt ceiling.
 */
import { JUPITER_LEND_MAINNET, JUPITER_LEND_PROGRAM, SOLANA_LENDING_SYSTEM, type JupiterEarnMarket, type JupiterVaultMarket, type SolanaLendingAsset,
  type SolanaLendingProfile } from '@defi-workflow-engine/action-registry';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { associatedTokenAddress, base58Encode, compileMessageV0, decodeLookupTable, findProgramAddress, fromBase64, publicKeyBytes, serializeMessageV0,
  sha256Hex, solanaAddress, toBase64, u32Bytes, u64Bytes, type LookupTables, type SolanaInstruction } from './solana.js';
import { assertMessageRoundTrip, decodeRpcAccount, rpcContextValue, setComputeUnitLimit, setComputeUnitPrice, simulateSolanaMessage, solanaRecord,
  solanaSwapHash, type RawSolanaAccount, type SolanaRpc } from './solana-swap.js';
import { unsignedTransactionBytes } from './kora.js';
import { buildSolanaLendingArtifacts, closeWrappedSolInstruction, compileSolanaLendingMessage, createAtaIdempotent, finishSolanaLendingReview, ratioBps,
  solanaLendingIntent, tokenProgramOf, verifySolanaLendingCluster, wrapSolInstructions, type JupiterEarnPositionView, type JupiterVaultPositionView, type SolanaLendingIntent,
  type SolanaLendingMarketView, type SolanaLendingPorts, type SolanaLendingReview, type SolanaLendingRiskCheck, type SolanaLendingSetupAccount,
  type SolanaLendingTokenDelta } from './solana-lending.js';

export const JUPITER_LEND_CODE = 'JUPITER_LEND';
const fail = (code: string, cause?: unknown): never => { throw new Error(`${JUPITER_LEND_CODE}_${code}`, cause === undefined ? undefined : { cause }); };
const JL = JUPITER_LEND_PROGRAM, S = SOLANA_LENDING_SYSTEM, WSOL = 'So11111111111111111111111111111111111111112';
const E9 = 10n ** 9n, E12 = 10n ** 12n, E13 = 10n ** 13n, E14 = 10n ** 14n, E15 = 10n ** 15n, E18 = 10n ** 18n, F4 = 10_000n, YEAR = 31_536_000n;
/** `i128::MIN`: `operate`'s sentinel for withdraw-all / pay-back-all. */
export const JUPITER_LEND_I128_MIN = -(1n << 127n);
export const JUPITER_LEND_TICKS = Object.freeze({ min: -16383, max: 16383, init: -2147483648 });
/** Vault account layouts the registry does not pin (official IDL; sha256('account:<Name>')[0..8], verified on live mainnet accounts). */
export const JUPITER_LEND_VAULT_ACCOUNTS = Object.freeze({ tick: Object.freeze({ discriminator: 'b05e43f785ad0773', size: 40 }),
  tickIdLiquidation: Object.freeze({ discriminator: '291cbec544d51fb5', size: 57 }), branch: Object.freeze({ discriminator: '0e3f643219081d05', size: 47 }),
  tickHasDebtArray: Object.freeze({ discriminator: '5be83c1d7c6731fc', size: 267 }) });
/** The official SDK's read-only simulation fee payer (`@jup-ag/lend`), used only to price an oracle when no owner is connected. Never signs. */
export const JUPITER_LEND_READ_SIMULATION_PAYER = 'HEyJLdMfZhhQ7FHCtjD5DWDFNFQhaeAVAsHeWqoY6dSD';
/**
 * A FULL withdraw's authored amount is the expected amount, projected to the server clock by discovery; the simulation runs at the chain's clock,
 * which may lag, so the redeemed amount may fall short of it by the interest of that lag. FloFi accepts at most 1 bp (+2 units) of shortfall —
 * about 50 minutes at 10% APR — and then reviews the simulated amount as the minimum received (minimumReceive = min(authored, simulated)).
 */
const fullWithdrawShortfall = (expected: bigint) => expected / 10_000n + 2n;
/** Seconds of interest a FULL repay ceiling must still cover beyond the simulated debt (Review TTL plus blockhash lifetime, with slack). */
export const JUPITER_LEND_REPAY_ACCRUAL_SECONDS = 600n;
/**
 * The highest borrow APR the protocol can charge, in bps: Liquidity stores a token's borrow rate as a u16 (bps) and a vault adds at most its i16
 * borrow-rate magnifier. A FULL repay pays back the debt at landing (`i128::MIN`), so its ceiling must cover interest at this rate over the whole
 * validity window: whatever third parties do to utilization meanwhile, the payback can never exceed the owner's ceiling.
 */
export const JUPITER_LEND_MAX_BORROW_APR_BPS = 65_535n + 32_767n;
/** Interest bound on `debt` over the validity window at the protocol's maximum rate, plus 2 units of rounding (raw units, rounded up). */
export const jupiterLendRepayAccrualBound = (debt: bigint, borrowRateMagnifier = 32_767): bigint =>
  (debt * (65_535n + BigInt(Math.max(0, Math.min(32_767, borrowRateMagnifier)))) * JUPITER_LEND_REPAY_ACCRUAL_SECONDS + 10_000n * 31_536_000n - 1n) / (10_000n * 31_536_000n) + 2n;
/** The smallest FULL repay ceiling FloFi accepts for a vault debt: debt + the payback's +1 rounding + the maximum-rate accrual bound. */
export const jupiterLendFullRepayCeiling = (debt: bigint, borrowRateMagnifier = 32_767): bigint => debt + 1n + jupiterLendRepayAccrualBound(debt, borrowRateMagnifier);
const POSITION_DISCOVERY_LIMIT = 64, MAX_HELPERS = 6;

// ---------------------------------------------------------------------------------------------------------------- bytes
const dv = (d: Uint8Array) => new DataView(d.buffer, d.byteOffset, d.byteLength);
const hex = (d: Uint8Array) => Buffer.from(d).toString('hex');
const at = (d: Uint8Array, offset: number, length: number) => { if (offset < 0 || offset + length > d.length) fail('ACCOUNT_INVALID', { reason: 'TRUNCATED' }); return offset; };
const r8 = (d: Uint8Array, o: number) => d[at(d, o, 1)]!;
const r16 = (d: Uint8Array, o: number) => dv(d).getUint16(at(d, o, 2), true);
const ri16 = (d: Uint8Array, o: number) => dv(d).getInt16(at(d, o, 2), true);
const r32 = (d: Uint8Array, o: number) => dv(d).getUint32(at(d, o, 4), true);
const ri32 = (d: Uint8Array, o: number) => dv(d).getInt32(at(d, o, 4), true);
const r64 = (d: Uint8Array, o: number) => dv(d).getBigUint64(at(d, o, 8), true);
const r128 = (d: Uint8Array, o: number) => r64(d, o) | r64(d, o + 8) << 64n;
const key = (d: Uint8Array, o: number) => base58Encode(d.slice(at(d, o, 32), o + 32));
/** Signed 128-bit little-endian (Borsh `i128`). */
export function readI128(data: Uint8Array, offset: number): bigint { const u = r128(data, offset); return u >= 1n << 127n ? u - (1n << 128n) : u; }
export function i128Bytes(value: bigint): number[] {
  if (value < JUPITER_LEND_I128_MIN || value >= 1n << 127n) fail('AMOUNT_INVALID');
  const u = value < 0n ? (1n << 128n) + value : value;
  return [...u64Bytes(u & 0xffff_ffff_ffff_ffffn), ...u64Bytes(u >> 64n)];
}
const u16Bytes = (value: number) => [value & 255, value >> 8 & 255];
const discriminator = (name: keyof typeof JL.instructions) => [...Buffer.from(JL.instructions[name], 'hex')];
const meta = (pubkey: string, isSigner: boolean, isWritable: boolean) => ({ pubkey, isSigner, isWritable });
const max = (a: bigint, b: bigint) => a > b ? a : b, min = (a: bigint, b: bigint) => a < b ? a : b;
const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;

// ---------------------------------------------------------------------------------------------------------------- PDAs
const enc = (text: string) => new TextEncoder().encode(text);
const pdaCache = new Map<string, string>();
function pda(seeds: readonly Uint8Array[], program: string): string {
  const id = program + ':' + seeds.map(hex).join(':');
  const hit = pdaCache.get(id);
  if (hit) return hit;
  const address = findProgramAddress(seeds, program);
  if (pdaCache.size > 4096) pdaCache.clear();
  pdaCache.set(id, address);
  return address;
}
const pk = publicKeyBytes, u16s = (n: number) => Uint8Array.from(u16Bytes(n)), u32s = (n: number) => Uint8Array.from(u32Bytes(n >>> 0));
const tickSeed = (tick: number) => { if (!Number.isSafeInteger(tick) || tick < JUPITER_LEND_TICKS.min || tick > JUPITER_LEND_TICKS.max) fail('TICK_OUT_OF_RANGE'); return u32s(tick + 16383); };
/** Every Jupiter Lend program-derived address FloFi uses (main market; official seeds, integers little-endian). */
export const jupiterLendPda = Object.freeze({
  liquidity: () => pda([enc('liquidity')], JL.liquidity),
  lendingAdmin: () => pda([enc('lending_admin')], JL.lending),
  vaultAdmin: () => pda([enc('vault_admin')], JL.vaults),
  fTokenMint: (mint: string) => pda([enc('f_token_mint'), pk(mint)], JL.lending),
  lending: (mint: string, fTokenMint: string) => pda([enc('lending'), pk(mint), pk(fTokenMint)], JL.lending),
  tokenReserve: (mint: string) => pda([enc('reserve'), pk(mint)], JL.liquidity),
  rateModel: (mint: string) => pda([enc('rate_model'), pk(mint)], JL.liquidity),
  userSupplyPosition: (mint: string, protocol: string) => pda([enc('user_supply_position'), pk(mint), pk(protocol)], JL.liquidity),
  userBorrowPosition: (mint: string, protocol: string) => pda([enc('user_borrow_position'), pk(mint), pk(protocol)], JL.liquidity),
  userClaim: (user: string, mint: string) => pda([enc('user_claim'), pk(user), pk(mint)], JL.liquidity),
  rewardsRateModel: (mint: string) => pda([enc('lending_rewards_rate_model'), pk(mint)], JL.rewardsRateModel),
  vaultConfig: (vaultId: number) => pda([enc('vault_config'), u16s(vaultId)], JL.vaults),
  vaultState: (vaultId: number) => pda([enc('vault_state'), u16s(vaultId)], JL.vaults),
  vaultMetadata: (vaultId: number) => pda([enc('vault_metadata'), u16s(vaultId)], JL.vaults),
  position: (vaultId: number, nftId: number) => pda([enc('position'), u16s(vaultId), u32s(nftId)], JL.vaults),
  positionMint: (vaultId: number, nftId: number) => pda([enc('position_mint'), u16s(vaultId), u32s(nftId)], JL.vaults),
  tick: (vaultId: number, tick: number) => pda([enc('tick'), u16s(vaultId), tickSeed(tick)], JL.vaults),
  tickIdLiquidation: (vaultId: number, tick: number, totalIds: number) => pda([enc('tick_id_liquidation'), u16s(vaultId), tickSeed(tick), u32s(Math.floor((totalIds + 2) / 3))], JL.vaults),
  tickHasDebt: (vaultId: number, index: number) => pda([enc('tick_has_debt'), u16s(vaultId), Uint8Array.of(index)], JL.vaults),
  branch: (vaultId: number, branchId: number) => pda([enc('branch'), u16s(vaultId), u32s(branchId)], JL.vaults),
  metadata: (mint: string) => pda([enc('metadata'), pk(S.metadata), pk(mint)], S.metadata),
});
/** The token account that must hold a vault position NFT: the owner's classic SPL Token ATA of the position mint. */
export const jupiterLendPositionTokenAccount = (owner: string, vaultId: number, nftId: number) =>
  associatedTokenAddress(owner, jupiterLendPda.positionMint(vaultId, nftId), S.token, S.associatedToken);
const liquidityVaultOf = (mint: string, program: string) => associatedTokenAddress(jupiterLendPda.liquidity(), mint, program, S.associatedToken);

// ---------------------------------------------------------------------------------------------------------------- decoders
function layout(data: Uint8Array, expected: { readonly discriminator: string; readonly size?: number }, name: string): Uint8Array {
  if (!(data instanceof Uint8Array) || data.length < 8 || hex(data.slice(0, 8)) !== expected.discriminator || expected.size !== undefined && data.length !== expected.size)
    fail('ACCOUNT_INVALID', { account: name });
  return data;
}
const A = JL.accounts;
export type JupiterLending = { mint: string; fTokenMint: string; lendingId: number; decimals: number; rewardsRateModel: string; liquidityExchangePrice: bigint;
  tokenExchangePrice: bigint; lastUpdateTimestamp: bigint; tokenReservesLiquidity: string; supplyPositionOnLiquidity: string };
export function decodeJupiterLending(data: Uint8Array): JupiterLending {
  const d = layout(data, A.lending, 'Lending');
  return { mint: key(d, 8), fTokenMint: key(d, 40), lendingId: r16(d, 72), decimals: r8(d, 74), rewardsRateModel: key(d, 75), liquidityExchangePrice: r64(d, 107),
    tokenExchangePrice: r64(d, 115), lastUpdateTimestamp: r64(d, 123), tokenReservesLiquidity: key(d, 131), supplyPositionOnLiquidity: key(d, 163) };
}
export type JupiterTokenReserve = { mint: string; vault: string; borrowRate: number; feeOnInterest: number; lastUtilization: number; lastUpdateTimestamp: bigint;
  supplyExchangePrice: bigint; borrowExchangePrice: bigint; maxUtilization: number; totalSupplyWithInterest: bigint; totalSupplyInterestFree: bigint;
  totalBorrowWithInterest: bigint; totalBorrowInterestFree: bigint; totalClaimAmount: bigint };
export function decodeJupiterTokenReserve(data: Uint8Array): JupiterTokenReserve {
  const d = layout(data, A.tokenReserve, 'TokenReserve');
  return { mint: key(d, 8), vault: key(d, 40), borrowRate: r16(d, 72), feeOnInterest: r16(d, 74), lastUtilization: r16(d, 76), lastUpdateTimestamp: r64(d, 78),
    supplyExchangePrice: r64(d, 86), borrowExchangePrice: r64(d, 94), maxUtilization: r16(d, 102), totalSupplyWithInterest: r64(d, 104),
    totalSupplyInterestFree: r64(d, 112), totalBorrowWithInterest: r64(d, 120), totalBorrowInterestFree: r64(d, 128), totalClaimAmount: r64(d, 136) };
}
export type JupiterUserSupplyPosition = { protocol: string; mint: string; withInterest: boolean; amount: bigint; withdrawalLimit: bigint; decayAmount: bigint;
  lastUpdate: bigint; expandPct: number; expandDuration: number; decayDuration: number; baseWithdrawalLimit: bigint; status: number };
export function decodeJupiterUserSupplyPosition(data: Uint8Array): JupiterUserSupplyPosition {
  const d = layout(data, A.userSupplyPosition, 'UserSupplyPosition');
  return { protocol: key(d, 8), mint: key(d, 40), withInterest: r8(d, 72) === 1, amount: r64(d, 73), withdrawalLimit: r64(d, 81), decayAmount: r64(d, 89),
    lastUpdate: r64(d, 97), expandPct: r16(d, 105), expandDuration: r32(d, 107), decayDuration: r32(d, 111), baseWithdrawalLimit: r64(d, 115), status: r8(d, 123) };
}
export type JupiterUserBorrowPosition = { protocol: string; mint: string; withInterest: boolean; amount: bigint; debtCeiling: bigint; lastUpdate: bigint;
  expandPct: number; expandDuration: number; baseDebtCeiling: bigint; maxDebtCeiling: bigint; status: number };
export function decodeJupiterUserBorrowPosition(data: Uint8Array): JupiterUserBorrowPosition {
  const d = layout(data, A.userBorrowPosition, 'UserBorrowPosition');
  return { protocol: key(d, 8), mint: key(d, 40), withInterest: r8(d, 72) === 1, amount: r64(d, 73), debtCeiling: r64(d, 81), lastUpdate: r64(d, 89),
    expandPct: r16(d, 97), expandDuration: r32(d, 99), baseDebtCeiling: r64(d, 103), maxDebtCeiling: r64(d, 111), status: r8(d, 119) };
}
export type JupiterRateModel = { mint: string; version: number; rateAtZero: number; kink1: number; rateAtKink1: number; rateAtMax: number; kink2: number; rateAtKink2: number };
export function decodeJupiterRateModel(data: Uint8Array): JupiterRateModel {
  const d = layout(data, A.rateModel, 'RateModel');
  const model = { mint: key(d, 8), version: r8(d, 40), rateAtZero: r16(d, 41), kink1: r16(d, 43), rateAtKink1: r16(d, 45), rateAtMax: r16(d, 47), kink2: r16(d, 49),
    rateAtKink2: r16(d, 51) };
  if (model.version !== 1 && model.version !== 2) fail('ACCOUNT_INVALID', { account: 'RateModel', reason: 'VERSION' });
  return model;
}
export type JupiterRewardsRateModel = { mint: string; startTvl: bigint; duration: bigint; startTime: bigint; yearlyReward: bigint; nextDuration: bigint; nextRewardAmount: bigint };
export function decodeJupiterRewardsRateModel(data: Uint8Array): JupiterRewardsRateModel {
  const d = layout(data, A.lendingRewardsRateModel, 'LendingRewardsRateModel');
  return { mint: key(d, 8), startTvl: r64(d, 40), duration: r64(d, 48), startTime: r64(d, 56), yearlyReward: r64(d, 64), nextDuration: r64(d, 72), nextRewardAmount: r64(d, 80) };
}
export type JupiterVaultConfig = { vaultId: number; supplyRateMagnifier: number; borrowRateMagnifier: number; collateralFactor: number; liquidationThreshold: number;
  liquidationMaxLimit: number; withdrawGap: number; liquidationPenalty: number; borrowFee: number; vaultType: number; oracle: string; rebalancer: string;
  liquidityProgram: string; oracleProgram: string; supplyToken: string; borrowToken: string };
export function decodeJupiterVaultConfig(data: Uint8Array): JupiterVaultConfig {
  const d = layout(data, A.vaultConfig, 'VaultConfig');
  return { vaultId: r16(d, 8), supplyRateMagnifier: ri16(d, 10), borrowRateMagnifier: ri16(d, 12), collateralFactor: r16(d, 14), liquidationThreshold: r16(d, 16),
    liquidationMaxLimit: r16(d, 18), withdrawGap: r16(d, 20), liquidationPenalty: r16(d, 22), borrowFee: r8(d, 24), vaultType: r8(d, 25), oracle: key(d, 26),
    rebalancer: key(d, 58), liquidityProgram: key(d, 90), oracleProgram: key(d, 122), supplyToken: key(d, 154), borrowToken: key(d, 186) };
}
export type JupiterVaultState = { vaultId: number; branchLiquidated: boolean; topmostTick: number; currentBranchId: number; totalBranchId: number; totalSupply: bigint;
  totalBorrow: bigint; totalPositions: number; absorbedDebtAmount: bigint; absorbedColAmount: bigint; absorbedDustDebt: bigint; liquiditySupplyExchangePrice: bigint;
  liquidityBorrowExchangePrice: bigint; vaultSupplyExchangePrice: bigint; vaultBorrowExchangePrice: bigint; nextPositionId: number; lastUpdateTimestamp: bigint };
export function decodeJupiterVaultState(data: Uint8Array): JupiterVaultState {
  const d = layout(data, A.vaultState, 'VaultState');
  return { vaultId: r16(d, 8), branchLiquidated: r8(d, 10) === 1, topmostTick: ri32(d, 11), currentBranchId: r32(d, 15), totalBranchId: r32(d, 19), totalSupply: r64(d, 23),
    totalBorrow: r64(d, 31), totalPositions: r32(d, 39), absorbedDebtAmount: r128(d, 43), absorbedColAmount: r128(d, 59), absorbedDustDebt: r64(d, 75),
    liquiditySupplyExchangePrice: r64(d, 83), liquidityBorrowExchangePrice: r64(d, 91), vaultSupplyExchangePrice: r64(d, 99), vaultBorrowExchangePrice: r64(d, 107),
    nextPositionId: r32(d, 115), lastUpdateTimestamp: r64(d, 119) };
}
export type JupiterVaultMetadata = { vaultId: number; lookupTable: string; supplyMintDecimals: number; borrowMintDecimals: number };
export function decodeJupiterVaultMetadata(data: Uint8Array): JupiterVaultMetadata {
  const d = layout(data, A.vaultMetadata, 'VaultMetadata');
  return { vaultId: r16(d, 8), lookupTable: key(d, 10), supplyMintDecimals: r8(d, 42), borrowMintDecimals: r8(d, 43) };
}
export type JupiterPosition = { vaultId: number; nftId: number; positionMint: string; isSupplyOnly: boolean; tick: number; tickId: number; supplyAmount: bigint; dustDebtAmount: bigint };
export function decodeJupiterPosition(data: Uint8Array): JupiterPosition {
  const d = layout(data, A.position, 'Position');
  return { vaultId: r16(d, 8), nftId: r32(d, 10), positionMint: key(d, 14), isSupplyOnly: r8(d, 46) === 1, tick: ri32(d, 47), tickId: r32(d, 51), supplyAmount: r64(d, 55),
    dustDebtAmount: r64(d, 63) };
}
export type JupiterTick = { vaultId: number; tick: number; isLiquidated: boolean; totalIds: number; rawDebt: bigint; isFullyLiquidated: boolean; liquidationBranchId: number; debtFactor: bigint };
export function decodeJupiterTick(data: Uint8Array): JupiterTick {
  const d = layout(data, JUPITER_LEND_VAULT_ACCOUNTS.tick, 'Tick');
  return { vaultId: r16(d, 8), tick: ri32(d, 10), isLiquidated: r8(d, 14) === 1, totalIds: r32(d, 15), rawDebt: r64(d, 19), isFullyLiquidated: r8(d, 27) === 1,
    liquidationBranchId: r32(d, 28), debtFactor: r64(d, 32) };
}
export type JupiterTickIdLiquidation = { vaultId: number; tick: number; tickMap: number };
export function decodeJupiterTickIdLiquidation(data: Uint8Array): JupiterTickIdLiquidation {
  const d = layout(data, JUPITER_LEND_VAULT_ACCOUNTS.tickIdLiquidation, 'TickIdLiquidation');
  return { vaultId: r16(d, 8), tick: ri32(d, 10), tickMap: r32(d, 14) };
}
export type JupiterBranch = { vaultId: number; branchId: number; status: number; minimaTick: number; debtLiquidity: bigint; debtFactor: bigint; connectedBranchId: number };
export function decodeJupiterBranch(data: Uint8Array): JupiterBranch {
  const d = layout(data, JUPITER_LEND_VAULT_ACCOUNTS.branch, 'Branch');
  return { vaultId: r16(d, 8), branchId: r32(d, 10), status: r8(d, 14), minimaTick: ri32(d, 15), debtLiquidity: r64(d, 23), debtFactor: r64(d, 31), connectedBranchId: r32(d, 39) };
}
export type JupiterOracleSource = { source: string; invert: boolean; multiplier: bigint; divisor: bigint; sourceType: number };
export type JupiterOracle = { nonce: number; sources: JupiterOracleSource[] };
/** Oracle (Borsh): nonce u16, sources Vec<{source, invert, multiplier u128, divisor u128, source_type u8}>, bump; allocated with zero padding. */
export function decodeJupiterOracle(data: Uint8Array): JupiterOracle {
  const d = layout(data, A.oracle, 'Oracle');
  const count = r32(d, 10);
  if (count < 1 || count > 8 || 14 + count * 66 + 1 > d.length) fail('ACCOUNT_INVALID', { account: 'Oracle', reason: 'SOURCES' });
  const sources = Array.from({ length: count }, (_, i) => { const o = 14 + i * 66;
    const s = { source: key(d, o), invert: r8(d, o + 32) === 1, multiplier: r128(d, o + 33), divisor: r128(d, o + 49), sourceType: r8(d, o + 65) };
    if (r8(d, o + 32) > 1 || s.sourceType > 12 || s.divisor === 0n) fail('ACCOUNT_INVALID', { account: 'Oracle', reason: 'SOURCE' });
    return s; });
  return { nonce: r16(d, 8), sources };
}
/**
 * A System-owned, data-less account where FloFi expects a token or program account: anyone can send lamports to a derivable address (an ATA, a
 * position, tick or branch PDA), and simulation reports an account the transaction closed as a lamport-free System account. It is not created:
 * the ATA program, Anchor `init` and Metaplex keep its lamports and charge the payer only the shortfall (as Kamino Lend treats it).
 */
const unallocated = (raw: RawSolanaAccount | undefined): boolean => !!raw && raw.owner === S.system && raw.data.length === 0;
const allocated = (raw: RawSolanaAccount | undefined): raw is NonNullable<RawSolanaAccount> => !!raw && !unallocated(raw);
const prefundedLamports = (raw: RawSolanaAccount | undefined): bigint => raw && unallocated(raw) ? raw.lamports : 0n;
/** SPL Token (classic) account: mint, owner, amount (165 bytes); null when absent, closed or only pre-funded. */
function splTokenAccount(raw: RawSolanaAccount, name: string): { mint: string; owner: string; amount: bigint; state: number } | null {
  if (!raw || raw.lamports === 0n && raw.data.length === 0 || unallocated(raw)) return null;
  if (raw.owner !== S.token || raw.data.length !== 165) fail('ACCOUNT_INVALID', { account: name });
  return { mint: key(raw.data, 0), owner: key(raw.data, 32), amount: r64(raw.data, 64), state: raw.data[108]! };
}
function splMint(raw: RawSolanaAccount, name: string): { supply: bigint; decimals: number; mintAuthority: boolean; freezeAuthority: boolean } {
  if (!raw) return fail('ACCOUNT_MISSING', { account: name });
  if (raw.owner !== S.token || raw.data.length !== 82 || raw.data[45] !== 1) fail('ACCOUNT_INVALID', { account: name });
  return { supply: r64(raw.data, 36), decimals: raw.data[44]!, mintAuthority: r32(raw.data, 0) === 1, freezeAuthority: r32(raw.data, 46) === 1 };
}
function owned(raw: RawSolanaAccount | undefined, program: string, name: string): Uint8Array {
  if (!raw) return fail('ACCOUNT_MISSING', { account: name });
  if (raw.owner !== program) fail('ACCOUNT_INVALID', { account: name, reason: 'OWNER' });
  return raw.data;
}

// ---------------------------------------------------------------------------------------------------------------- math
/** Liquidity-layer supply and borrow exchange prices (1e12) accrued to `now` (port of lend-read `calculateExchangePrice`). */
export function jupiterLiquidityExchangePrices(reserve: JupiterTokenReserve, nowSeconds: bigint): { supplyExchangePrice: bigint; borrowExchangePrice: bigint } {
  const sEx = reserve.supplyExchangePrice, bEx = reserve.borrowExchangePrice, rate = BigInt(reserve.borrowRate);
  if (sEx === 0n || bEx === 0n) fail('EXCHANGE_PRICE_INVALID');
  const dt = nowSeconds - reserve.lastUpdateTimestamp;
  if (dt <= 0n || rate === 0n) return { supplyExchangePrice: sEx, borrowExchangePrice: bEx };
  const borrowExchangePrice = bEx + bEx * rate * dt / (YEAR * F4);
  const ratio = (withInterest: bigint, free: bigint) => withInterest > free ? free * F4 / withInterest : withInterest < free ? withInterest * F4 / free : withInterest > 0n ? F4 : 0n;
  const sw = reserve.totalSupplyWithInterest, sf = reserve.totalSupplyInterestFree, bw = reserve.totalBorrowWithInterest, bf = reserve.totalBorrowInterestFree;
  const supplyRatio = ratio(sw, sf), borrowRatio = ratio(bw, bf), supplyInverse = sw < sf, borrowInverse = bw < bf;
  if (borrowRatio === 1n || supplyInverse && supplyRatio === 0n) return { supplyExchangePrice: sEx, borrowExchangePrice };
  const util = BigInt(reserve.lastUtilization);
  let yieldRatio = supplyInverse ? util * (E18 + E18 * F4 / supplyRatio) / F4 : util * E18 * (F4 + supplyRatio) / (F4 * F4);
  const adjusted = borrowInverse ? borrowRatio * E18 / (F4 + borrowRatio) : E18 - borrowRatio * E18 / (F4 + borrowRatio);
  yieldRatio = yieldRatio * adjusted * F4 / E18 / E18;
  const supplyRate = rate * yieldRatio * (F4 - BigInt(reserve.feeOnInterest));
  return { supplyExchangePrice: sEx + sEx * supplyRate * dt / (YEAR * F4) / (F4 * F4), borrowExchangePrice };
}
/** Liquidity supply APR in bps from stored state (lend-read `processOverallTokenData`). */
export function jupiterLiquiditySupplyRateBps(reserve: JupiterTokenReserve): number {
  if (reserve.totalSupplyWithInterest === 0n) return 0;
  const borrow = reserve.totalBorrowWithInterest * reserve.borrowExchangePrice / E12, supply = reserve.totalSupplyWithInterest * reserve.supplyExchangePrice / E12;
  return supply === 0n ? 0 : Number(BigInt(reserve.borrowRate) * (F4 - BigInt(reserve.feeOnInterest)) * borrow / (supply * F4));
}
/** Borrow APR (bps) of a rate model at a utilization (bps): linear segments to kink1 (and kink2 for v2), then to 100%. */
export function jupiterRateModelBorrowRateBps(model: JupiterRateModel, utilizationBps: number): number {
  const u = BigInt(utilizationBps), points: [bigint, bigint][] = model.version === 1
    ? [[0n, BigInt(model.rateAtZero)], [BigInt(model.kink1), BigInt(model.rateAtKink1)], [F4, BigInt(model.rateAtMax)]]
    : [[0n, BigInt(model.rateAtZero)], [BigInt(model.kink1), BigInt(model.rateAtKink1)], [BigInt(model.kink2), BigInt(model.rateAtKink2)], [F4, BigInt(model.rateAtMax)]];
  for (let i = 1; i < points.length; i++) {
    const [x0, y0] = points[i - 1]!, [x1, y1] = points[i]!;
    if (u <= x1 || i === points.length - 1) return x1 === x0 ? Number(y1) : Number(y0 + (y1 - y0) * (u - x0) / (x1 - x0));
  }
  return model.rateAtMax;
}
/** Current and queued rewards rates (1e14 = 100%, capped at 50%) for `totalAssets` (port of lend-read `getRewardsRates`, the program's precision). */
export function jupiterRewardsRates(model: JupiterRewardsRateModel, totalAssets: bigint) {
  const zero = { currentRate: 0n, currentStart: 0n, currentEnd: 0n, nextRate: 0n, nextStart: 0n, nextEnd: 0n };
  const end = model.startTime + model.duration, cap = 50n * E12;
  if (model.startTime === 0n || end === 0n || model.duration === 0n || totalAssets === 0n) return zero;
  const currentRate = totalAssets >= model.startTvl ? min(model.yearlyReward * E14 / totalAssets, cap) : 0n;
  let nextRate = 0n, nextStart = 0n, nextEnd = 0n;
  if (model.nextRewardAmount > 0n) {
    nextStart = end; nextEnd = end + model.nextDuration;
    if (totalAssets >= model.startTvl && model.nextDuration > 0n) nextRate = min(model.nextRewardAmount * YEAR / model.nextDuration * E14 / totalAssets, cap);
  }
  return { currentRate, currentStart: model.startTime, currentEnd: end, nextRate, nextStart, nextEnd };
}
/**
 * The jlToken exchange price (1e12) at `now`, rewards included at the program's 1e14 precision (port of lend-read `calculateNewExchangePriceSync`;
 * matched the program's `update_rate` with diff 0; @jup-ag/lend 1.0.0's 1e12 rewards term is wrong and is not used).
 */
export function jupiterEarnExchangePrice(lending: JupiterLending, rewards: JupiterRewardsRateModel, fTokenSupply: bigint, liquiditySupplyExchangePrice: bigint, nowSeconds: bigint): bigint {
  const old = lending.tokenExchangePrice, oldLiquidity = lending.liquidityExchangePrice;
  if (old === 0n) return E12;
  const r = jupiterRewardsRates(rewards, old * fTokenSupply / E12);
  let last = lending.lastUpdateTimestamp, total = 0n;
  if (r.currentStart > 0n && r.currentRate > 0n && last < r.currentEnd) {
    if (last < r.currentStart) last = r.currentStart;
    const end = nowSeconds < r.currentEnd ? nowSeconds : r.currentEnd;
    if (end > last) { total += r.currentRate * (end - last) / YEAR; last = end; }
  }
  if (r.nextStart > 0n && r.nextEnd > 0n && r.nextRate > 0n && nowSeconds > r.nextStart) {
    const start = max(last, r.nextStart), end = min(nowSeconds, r.nextEnd);
    if (end > start) total += r.nextRate * (end - start) / YEAR;
  }
  const liquidityReturn = oldLiquidity === 0n ? 0n : (liquiditySupplyExchangePrice - oldLiquidity) * E14 / oldLiquidity;
  return old + old * (total + liquidityReturn) / E14;
}
/** The Earn rewards stream APR in bps (shown separately, never folded into the supply rate); 0 outside its active period. */
export function jupiterEarnRewardsAprBps(lending: JupiterLending, rewards: JupiterRewardsRateModel, fTokenSupply: bigint, nowSeconds: bigint): number {
  const r = jupiterRewardsRates(rewards, lending.tokenExchangePrice * fTokenSupply / E12);
  const rate = nowSeconds >= r.currentStart && nowSeconds < r.currentEnd ? r.currentRate : nowSeconds >= r.nextStart && nowSeconds < r.nextEnd ? r.nextRate : 0n;
  return Number(rate * F4 / E14);
}
/** Earn deposit shares: floor(assets × 1e12 / price); withdraw burns ceil; redeem pays floor (rounding in the protocol's favour). */
export const jupiterEarnDepositShares = (assets: bigint, exchangePrice: bigint) => assets * E12 / exchangePrice;
export const jupiterEarnWithdrawShares = (assets: bigint, exchangePrice: bigint) => ceilDiv(assets * E12, exchangePrice);
export const jupiterEarnRedeemAssets = (shares: bigint, exchangePrice: bigint) => shares * exchangePrice / E12;
/**
 * A protocol's current withdrawal limit at Liquidity (raw), with the automated expansion since the last update (port of lend-read
 * `calcWithdrawalLimitBeforeOperate`). An expansion duration of zero keeps the stored limit (the conservative reading).
 */
export function jupiterWithdrawalLimit(position: JupiterUserSupplyPosition, nowSeconds: bigint): bigint {
  const last = position.withdrawalLimit;
  if (last === 0n) return 0n;
  const maxWithdrawable = position.amount * BigInt(position.expandPct) / F4, minimum = position.amount - maxWithdrawable;
  if (position.expandDuration === 0) return max(last, minimum);
  const elapsed = max(0n, nowSeconds - position.lastUpdate), expanded = maxWithdrawable * elapsed / BigInt(position.expandDuration);
  const current = last > expanded ? last - expanded : 0n;
  return minimum > current ? minimum : current;
}
/** What a Liquidity supplier (the Earn Lending PDA or a vault) can withdraw now (native units), capped by the Liquidity token balance. */
export function jupiterWithdrawable(position: JupiterUserSupplyPosition, supplyExchangePrice: bigint, liquidityBalance: bigint, nowSeconds: bigint): bigint {
  const limit = jupiterWithdrawalLimit(position, nowSeconds);
  const supply = position.withInterest ? position.amount * supplyExchangePrice / E12 : position.amount;
  const limited = position.withInterest ? limit * supplyExchangePrice / E12 : limit;
  return min(supply > limited ? supply - limited : 0n, liquidityBalance);
}
/** A vault's current debt ceiling at Liquidity (raw), with expansion (port of lend-read `calcBorrowLimitBeforeOperate`). */
export function jupiterBorrowLimit(position: JupiterUserBorrowPosition, nowSeconds: bigint): bigint {
  const expansion = position.amount * BigInt(position.expandPct) / F4, expandedMax = position.amount + expansion, base = position.baseDebtCeiling;
  if (nowSeconds < position.lastUpdate || position.expandDuration === 0) return base;
  let current = expansion * (nowSeconds - position.lastUpdate) / BigInt(position.expandDuration) + position.debtCeiling;
  if (current < base) return base;
  if (current > expandedMax) current = expandedMax;
  if (current > position.maxDebtCeiling) current = position.maxDebtCeiling;
  return current;
}
/** Reserve totals (native, with interest) at the given exchange prices. */
export function jupiterReserveTotals(reserve: JupiterTokenReserve, prices: { supplyExchangePrice: bigint; borrowExchangePrice: bigint }) {
  return { totalSupply: reserve.totalSupplyWithInterest * prices.supplyExchangePrice / E12 + reserve.totalSupplyInterestFree,
    totalBorrow: reserve.totalBorrowWithInterest * prices.borrowExchangePrice / E12 + reserve.totalBorrowInterestFree };
}
/** A vault's collateral withdrawable now (native): limit headroom minus the withdraw gap, ×0.999999, capped by Liquidity (lend-read). */
export function jupiterVaultWithdrawable(position: JupiterUserSupplyPosition, config: JupiterVaultConfig, supplyExchangePrice: bigint, liquidityBalance: bigint, nowSeconds: bigint): bigint {
  const supply = position.withInterest ? position.amount * supplyExchangePrice / E12 : position.amount;
  if (supply === 0n) return 0n;
  const limit = jupiterWithdrawalLimit(position, nowSeconds), limited = position.withInterest ? limit * supplyExchangePrice / E12 : limit;
  const until = supply > limited ? supply - limited : 0n, gap = supply * BigInt(config.withdrawGap) / 1000n;
  return min(until > gap ? (until - gap) * 999_999n / 1_000_000n : 0n, liquidityBalance);
}
/** A vault's debt borrowable now (native): min(debt-ceiling headroom, utilization headroom) ×0.999999, capped by the Liquidity balance (lend-read). */
export function jupiterVaultBorrowable(position: JupiterUserBorrowPosition, reserve: JupiterTokenReserve, prices: { supplyExchangePrice: bigint; borrowExchangePrice: bigint },
  liquidityBalance: bigint, nowSeconds: bigint): bigint {
  const borrow = position.withInterest ? position.amount * prices.borrowExchangePrice / E12 : position.amount;
  const limitRaw = jupiterBorrowLimit(position, nowSeconds), limit = position.withInterest ? limitRaw * prices.borrowExchangePrice / E12 : limitRaw;
  const totals = jupiterReserveTotals(reserve, prices), maxUtilization = BigInt(reserve.maxUtilization || 9_500);
  const utilizationLimit = maxUtilization * totals.totalSupply / F4;
  const untilUtilization = utilizationLimit > totals.totalBorrow ? utilizationLimit - totals.totalBorrow : 0n, untilCeiling = limit > borrow ? limit - borrow : 0n;
  return min(min(untilCeiling, untilUtilization) * 999_999n / 1_000_000n, liquidityBalance);
}
export type JupiterVaultExchangePrices = { liquiditySupplyExchangePrice: bigint; liquidityBorrowExchangePrice: bigint; vaultSupplyExchangePrice: bigint; vaultBorrowExchangePrice: bigint };
/** Vault exchange prices (1e12) at `now`: Liquidity growth plus the additive rate magnifiers (port of lend-read `updateExchangePrices`; diff 0). */
export function jupiterVaultExchangePrices(config: JupiterVaultConfig, state: JupiterVaultState, supplyReserve: JupiterTokenReserve, borrowReserve: JupiterTokenReserve,
  nowSeconds: bigint): JupiterVaultExchangePrices {
  const liquiditySupply = jupiterLiquidityExchangePrices(supplyReserve, nowSeconds).supplyExchangePrice;
  const liquidityBorrow = jupiterLiquidityExchangePrices(borrowReserve, nowSeconds).borrowExchangePrice;
  if (state.liquiditySupplyExchangePrice === 0n || state.liquidityBorrowExchangePrice === 0n || liquiditySupply < state.liquiditySupplyExchangePrice ||
      liquidityBorrow < state.liquidityBorrowExchangePrice) fail('EXCHANGE_PRICE_INVALID');
  const dt = max(0n, nowSeconds - state.lastUpdateTimestamp), oldSupply = state.vaultSupplyExchangePrice, oldBorrow = state.vaultBorrowExchangePrice;
  let vaultSupply = oldSupply * (liquiditySupply * E18 / state.liquiditySupplyExchangePrice) / E18;
  if (config.supplyRateMagnifier !== 0) { const change = oldSupply * dt * BigInt(Math.abs(config.supplyRateMagnifier)) / F4 / YEAR; vaultSupply += config.supplyRateMagnifier > 0 ? change : -change; }
  let vaultBorrow = ceilDiv(oldBorrow * (liquidityBorrow * E18 / state.liquidityBorrowExchangePrice), E18);
  if (config.borrowRateMagnifier !== 0) { const change = oldBorrow * dt * BigInt(Math.abs(config.borrowRateMagnifier)) / F4 / YEAR; vaultBorrow += config.borrowRateMagnifier > 0 ? change : -change; }
  return { liquiditySupplyExchangePrice: liquiditySupply, liquidityBorrowExchangePrice: liquidityBorrow, vaultSupplyExchangePrice: vaultSupply, vaultBorrowExchangePrice: vaultBorrow };
}
const RATIO_FACTORS = [18419115400608638658n, 18391528108445969703n, 18336477419114433396n, 18226869890870665593n, 18009616477100071088n, 17582847377087825313n,
  16759408633341240198n, 15226414841393184936n, 12568272644527235157n, 8563108841104354677n, 3975055583337633975n, 856577552520149366n, 39775317560084773n,
  85764505686420n, 398745188n];
/** Debt per collateral (raw, ×2^48) at a tick: 1.0015^tick (exact port of the official `TickMath.getRatioAtTick`). */
export function jupiterRatioAtTick(tick: number): bigint {
  if (!Number.isSafeInteger(tick) || tick < JUPITER_LEND_TICKS.min || tick > JUPITER_LEND_TICKS.max) fail('TICK_OUT_OF_RANGE');
  const abs = Math.abs(tick);
  let factor = abs & 1 ? RATIO_FACTORS[0]! : 1n << 64n;
  for (let bit = 1; bit < 15; bit++) if (abs & 1 << bit) factor = factor * RATIO_FACTORS[bit]! >> 64n;
  let precision = 0n;
  if (tick > 0) { factor = ((1n << 128n) - 1n) / factor; if (factor % 65_536n !== 0n) precision = 1n; }
  return (factor >> 16n) + precision;
}
const ZERO_TICK_RATIO = 1n << 48n;
const TICK_STEPS: readonly (readonly [number, bigint])[] = [[8192, 2150859953785115391n], [4096, 4637736467054931n], [2048, 215354044936586n], [1024, 46406254420777n],
  [512, 21542110950596n], [256, 14677230989051n], [128, 12114962232319n], [64, 11006798913544n], [32, 10491329235871n], [16, 10242718992470n], [8, 10120631893548n],
  [4, 10060135135051n], [2, 10030022500000n]];
/** The tick at a ratio (×2^48), rounded down (exact port of the official `TickMath.getTickAtRatio`). */
export function jupiterTickAtRatio(ratioX48: bigint): number {
  if (ratioX48 < 6093n || ratioX48 > 13002088133096036565414295n) fail('RATIO_OUT_OF_RANGE');
  const negative = ratioX48 < ZERO_TICK_RATIO;
  let factor = negative ? ZERO_TICK_RATIO * E13 / ratioX48 : ratioX48 * E13 / ZERO_TICK_RATIO, tick = 0;
  for (const [bit, step] of TICK_STEPS) if (factor >= step) { tick |= bit; factor = factor * E13 / step; }
  if (factor >= 10015000000000n) tick |= 1;
  return negative ? ~tick : tick;
}
/** The tick a position lands on after `operate` (port of the official `calculateFinalPosition`, raw 9-decimal amounts). */
export function jupiterFinalTick(colRaw: bigint, netDebtRaw: bigint): number {
  if (netDebtRaw <= 0n || colRaw <= 0n) return JUPITER_LEND_TICKS.min;
  const ratio = (netDebtRaw * 1_000_000_001n / E9 + 1n) * ZERO_TICK_RATIO / colRaw;
  // Outside the official ratio bounds the tick is clamped (the minimum tick's ratio still covers any smaller debt).
  if (ratio < 6093n) return JUPITER_LEND_TICKS.min;
  if (ratio > 13002088133096036565414295n) return JUPITER_LEND_TICKS.max;
  return Math.max(JUPITER_LEND_TICKS.min, Math.min(JUPITER_LEND_TICKS.max, jupiterTickAtRatio(ratio) + 1));
}
const scale9 = (decimals: number) => { if (!Number.isSafeInteger(decimals) || decimals < 0 || decimals > 9) fail('VAULT_UNSUPPORTED', { reason: 'DECIMALS' }); return 10n ** BigInt(9 - decimals); };
export type JupiterPositionAmounts = { colRaw: bigint; debtRaw: bigint; dustRaw: bigint; netDebtRaw: bigint; supplyOnly: boolean; collateral: bigint; debt: bigint; dust: bigint };
/** A position's collateral and debt (native units, interest included) from Position + vault exchange prices (lend-read `buildNftPositionFromPositionAccount`). */
export function jupiterPositionAmounts(position: Pick<JupiterPosition, 'isSupplyOnly' | 'tick' | 'supplyAmount' | 'dustDebtAmount'>, prices: Pick<JupiterVaultExchangePrices,
  'vaultSupplyExchangePrice' | 'vaultBorrowExchangePrice'>, supplyDecimals: number, borrowDecimals: number): JupiterPositionAmounts {
  const colRaw = position.supplyAmount, supplyOnly = position.isSupplyOnly || position.tick === JUPITER_LEND_TICKS.init;
  const debtRaw = supplyOnly ? 0n : jupiterRatioAtTick(position.tick) * colRaw >> 48n;
  const dustRaw = supplyOnly ? 0n : position.dustDebtAmount, netDebtRaw = debtRaw > dustRaw ? debtRaw - dustRaw : 0n;
  const sScale = scale9(supplyDecimals), bScale = scale9(borrowDecimals);
  return { colRaw, debtRaw, dustRaw: netDebtRaw === 0n ? 0n : dustRaw, netDebtRaw, supplyOnly, collateral: colRaw * prices.vaultSupplyExchangePrice / E12 / sScale,
    // Owed debt rounds up (as Kamino's view does): a sub-unit residual is still debt, never shown as 0 (and never read as fully repaid).
    debt: ceilDiv(netDebtRaw * prices.vaultBorrowExchangePrice, E12 * bScale), dust: (netDebtRaw === 0n ? 0n : dustRaw) * prices.vaultBorrowExchangePrice / E12 / bScale };
}
/** Debt ratio (bps) = debt / (collateral × price) with both sides normalized to 9 decimals; price is the oracle's 1e15 debt-per-collateral. */
export function jupiterDebtRatioBps(collateral: bigint, debt: bigint, supplyDecimals: number, borrowDecimals: number, oraclePrice: bigint): number | null {
  if (debt === 0n) return 0;
  return ratioBps(debt * scale9(borrowDecimals) * E15, collateral * scale9(supplyDecimals) * oraclePrice);
}
/** FloFi's limit in protocol terms: debt ratio at most half the liquidation threshold, and never above the protocol's collateral factor. */
export const jupiterVaultRiskLimitBps = (config: Pick<JupiterVaultConfig, 'collateralFactor' | 'liquidationThreshold'>, multiple = 2) =>
  Math.min(Math.floor(config.liquidationThreshold * 10 / multiple), config.collateralFactor * 10);
const decimal = (value: bigint, scale: bigint, places = 6) => `${value / scale}.${(value % scale * 10n ** BigInt(places) / scale).toString().padStart(places, '0')}`;

// ---------------------------------------------------------------------------------------------------------------- Earn instructions
export type JupiterEarnAccounts = { owner: string; tokenProgram: string; assetAccount: string; shareAccount: string; lendingAdmin: string; rateModel: string;
  liquidity: string; claim: string };
export function jupiterEarnAccounts(market: JupiterEarnMarket, owner: string): JupiterEarnAccounts {
  const tokenProgram = tokenProgramOf(market.asset.program);
  return { owner, tokenProgram, assetAccount: associatedTokenAddress(owner, market.asset.mint, tokenProgram, S.associatedToken),
    // The jlToken mint uses the underlying's token program, so its ATA does too.
    shareAccount: associatedTokenAddress(owner, market.fTokenMint, tokenProgram, S.associatedToken), lendingAdmin: jupiterLendPda.lendingAdmin(),
    rateModel: jupiterLendPda.rateModel(market.asset.mint), liquidity: jupiterLendPda.liquidity(), claim: jupiterLendPda.userClaim(jupiterLendPda.lendingAdmin(), market.asset.mint) };
}
/** `lending.deposit(assets)`: 17 accounts in IDL order (identical to mainnet and the official API's output). */
export function jupiterEarnDepositInstruction(market: JupiterEarnMarket, owner: string, assets: bigint): SolanaInstruction {
  const a = jupiterEarnAccounts(market, owner);
  return { programId: JL.lending, data: Uint8Array.from([...discriminator('deposit'), ...u64Bytes(assets)]), accounts: [
    meta(owner, true, true), meta(a.assetAccount, false, true), meta(a.shareAccount, false, true), meta(market.asset.mint, false, false), meta(a.lendingAdmin, false, false),
    meta(market.lending, false, true), meta(market.fTokenMint, false, true), meta(market.tokenReserve, false, true), meta(market.supplyPosition, false, true),
    meta(a.rateModel, false, false), meta(market.liquidityVault, false, true), meta(a.liquidity, false, true), meta(JL.liquidity, false, false),
    meta(market.rewardsRateModel, false, false), meta(a.tokenProgram, false, false), meta(S.associatedToken, false, false), meta(S.system, false, false)] };
}
function earnExit(name: 'withdraw' | 'redeem', market: JupiterEarnMarket, owner: string, value: bigint): SolanaInstruction {
  const a = jupiterEarnAccounts(market, owner);
  return { programId: JL.lending, data: Uint8Array.from([...discriminator(name), ...u64Bytes(value)]), accounts: [
    meta(owner, true, true), meta(a.shareAccount, false, true), meta(a.assetAccount, false, true), meta(a.lendingAdmin, false, false), meta(market.lending, false, true),
    meta(market.asset.mint, false, false), meta(market.fTokenMint, false, true), meta(market.tokenReserve, false, true), meta(market.supplyPosition, false, true),
    meta(a.rateModel, false, false), meta(market.liquidityVault, false, true), meta(a.claim, false, true), meta(a.liquidity, false, true), meta(JL.liquidity, false, false),
    meta(market.rewardsRateModel, false, false), meta(a.tokenProgram, false, false), meta(S.associatedToken, false, false), meta(S.system, false, false)] };
}
/** `lending.withdraw(amount)`: 18 accounts; the claim slot is the Liquidity `user_claim` PDA of the lending admin (as the SDK and API pass it). */
export const jupiterEarnWithdrawInstruction = (market: JupiterEarnMarket, owner: string, amount: bigint) => earnExit('withdraw', market, owner, amount);
/** `lending.redeem(shares)`: the 18 withdraw accounts; the precise full exit redeems the exact share balance. */
export const jupiterEarnRedeemInstruction = (market: JupiterEarnMarket, owner: string, shares: bigint) => earnExit('redeem', market, owner, shares);

// ---------------------------------------------------------------------------------------------------------------- oracle
/** `oracle.get_exchange_rate_operate(nonce)` with the Oracle's sources as remaining read-only accounts. */
export function jupiterOracleOperateInstruction(oracleAddress: string, oracle: JupiterOracle): SolanaInstruction {
  return { programId: JL.oracle, data: Uint8Array.from([...discriminator('getExchangeRateOperate'), ...u16Bytes(oracle.nonce)]),
    accounts: [meta(oracleAddress, false, false), ...oracle.sources.map(s => meta(s.source, false, false))] };
}
/**
 * The vault's operate price (debt per collateral, 1e15, 9-decimal normalized) by a READ-ONLY `simulateTransaction` (sigVerify false,
 * replaceRecentBlockhash true; the fee payer only has to exist). The runtime trims trailing zero bytes of return data, so up to 16 bytes are
 * accepted. No return data, an error or a zero price fails closed `JUPITER_LEND_ORACLE_UNAVAILABLE`.
 */
export async function readJupiterLendOraclePrice(rpc: SolanaRpc, oracleAddress: string, oracle: JupiterOracle, feePayer: string, blockhash: string): Promise<bigint> {
  let value: Record<string, unknown>;
  try {
    const message = serializeMessageV0(compileMessageV0(feePayer, [jupiterOracleOperateInstruction(oracleAddress, oracle)], blockhash, {}));
    value = rpcContextValue(await rpc('simulateTransaction', [toBase64(unsignedTransactionBytes(message)), { encoding: 'base64', sigVerify: false,
      replaceRecentBlockhash: true, commitment: 'confirmed' }]));
  } catch (cause) { return fail('ORACLE_UNAVAILABLE', cause); }
  const returned = value.returnData && typeof value.returnData === 'object' ? value.returnData as Record<string, unknown> : null;
  if (value.err !== null || !returned || returned.programId !== JL.oracle || !Array.isArray(returned.data) || returned.data[1] !== 'base64') fail('ORACLE_UNAVAILABLE', { err: value.err ?? null });
  let bytes: Uint8Array;
  try { bytes = fromBase64((returned!.data as unknown[])[0], 64); } catch (cause) { return fail('ORACLE_UNAVAILABLE', cause); }
  if (bytes.length > 16) fail('ORACLE_UNAVAILABLE', { reason: 'RETURN_DATA_LENGTH' });
  const padded = new Uint8Array(16); padded.set(bytes);
  const price = r128(padded, 0);
  if (price === 0n) fail('ORACLE_UNAVAILABLE', { reason: 'ZERO_PRICE' });
  return price;
}

// ---------------------------------------------------------------------------------------------------------------- RPC reads
/**
 * One RPC request. A transport that could not answer (refused, rate limited, timed out, a method the transport denies) is unavailability:
 * `JUPITER_LEND_RPC_UNAVAILABLE`, or the caller's own closed code. The answer's shape is checked by the caller (`JUPITER_LEND_RPC_INVALID`).
 */
async function request(rpc: SolanaRpc, method: string, params: readonly unknown[], unavailable = 'RPC_UNAVAILABLE'): Promise<unknown> {
  try { return await rpc(method, params); } catch (cause) { return fail(unavailable, cause); }
}
/** The same transport with every rejection classified as `request` does (for the shared helpers that call the RPC themselves). */
const answering = (rpc: SolanaRpc): SolanaRpc => (method, params) => request(rpc, method, params);
async function readAccounts(rpc: SolanaRpc, keys: readonly string[], minContextSlot?: number): Promise<{ slot: number; accounts: Map<string, RawSolanaAccount> }> {
  const unique = [...new Set(keys)], out = new Map<string, RawSolanaAccount>();
  let slot = 0;
  for (let i = 0; i < unique.length; i += 100) {
    const batch = unique.slice(i, i + 100);
    const answer = await request(rpc, 'getMultipleAccounts', [batch, { encoding: 'base64', commitment: 'confirmed', ...minContextSlot === undefined ? {} : { minContextSlot } }]);
    let result: Record<string, unknown>;
    try { result = solanaRecord(answer, 'X'); } catch (cause) { return fail('RPC_INVALID', cause); }
    const context = result.context && typeof result.context === 'object' ? result.context as Record<string, unknown> : null;
    if (!context || !Number.isSafeInteger(context.slot) || !Array.isArray(result.value) || result.value.length !== batch.length) fail('RPC_INVALID');
    if (minContextSlot !== undefined && (context!.slot as number) < minContextSlot) fail('RPC_STALE');
    slot = Math.max(slot, context!.slot as number);
    try { batch.forEach((k, j) => out.set(k, decodeRpcAccount((result.value as unknown[])[j]))); } catch (cause) { return fail('RPC_INVALID', cause); }
  }
  return { slot, accounts: out };
}
async function latestBlockhash(rpc: SolanaRpc): Promise<{ blockhash: string; lastValidBlockHeight: number }> {
  let latest: Record<string, unknown>;
  const answer = await request(rpc, 'getLatestBlockhash', [{ commitment: 'confirmed' }]);
  try { latest = rpcContextValue(answer); } catch (cause) { return fail('RPC_INVALID', cause); }
  let blockhash: string;
  try { blockhash = solanaAddress(latest.blockhash); } catch (cause) { return fail('RPC_INVALID', cause); }
  if (!Number.isSafeInteger(latest.lastValidBlockHeight)) fail('RPC_INVALID');
  return { blockhash, lastValidBlockHeight: latest.lastValidBlockHeight as number };
}
/**
 * Shared helpers raise their own closed codes; given an `answering` transport, a transport failure is already `JUPITER_LEND_RPC_UNAVAILABLE`, so
 * anything else not under this adapter's prefix is a malformed answer (`JUPITER_LEND_RPC_INVALID`).
 */
async function closed<T>(promise: Promise<T>): Promise<T> {
  try { return await promise; } catch (cause) { return (cause as Error)?.message?.startsWith(`${JUPITER_LEND_CODE}_`) ? Promise.reject(cause) : fail('RPC_INVALID', cause); }
}
async function rentExempt(rpc: SolanaRpc, size: number): Promise<bigint> {
  const value = await request(rpc, 'getMinimumBalanceForRentExemption', [size, { commitment: 'confirmed' }]);
  if (!Number.isSafeInteger(value) || (value as number) <= 0) fail('RPC_INVALID');
  return BigInt(value as number);
}
/** Lookup-table contents come from the chain (owner AddressLookupTab1e…, active), never from the provider. */
export async function verifyJupiterLendLookupTable(rpc: SolanaRpc, address: string): Promise<LookupTables> {
  const { accounts } = await readAccounts(rpc, [address]);
  const raw = accounts.get(address);
  if (!raw || raw.owner !== S.addressLookupTable) fail('LOOKUP_TABLE_UNVERIFIED');
  let table: ReturnType<typeof decodeLookupTable>;
  try { table = decodeLookupTable(raw!.data); } catch (cause) { return fail('LOOKUP_TABLE_UNVERIFIED', cause); }
  if (!table.active) fail('LOOKUP_TABLE_INACTIVE');
  return { [address]: table.addresses };
}
type TokenAccountRow = { address: string; mint: string; owner: string; amount: bigint };
async function ownerTokenAccounts(rpc: SolanaRpc, owner: string, filter: { mint: string } | { programId: string }): Promise<TokenAccountRow[]> {
  const answer = await request(rpc, 'getTokenAccountsByOwner', [owner, filter, { encoding: 'base64', commitment: 'confirmed' }]);
  let listed: Record<string, unknown>;
  try { listed = solanaRecord(answer, 'X'); } catch (cause) { return fail('RPC_INVALID', cause); }
  if (!Array.isArray(listed.value)) fail('RPC_INVALID');
  return (listed.value as unknown[]).map(item => {
    let address: string, raw: RawSolanaAccount;
    try { const row = solanaRecord(item, 'X'); address = solanaAddress(row.pubkey); raw = decodeRpcAccount(row.account); } catch (cause) { return fail('RPC_INVALID', cause); }
    const t = splTokenAccount(raw, 'TokenAccount');
    if (!t || t.owner !== owner || 'mint' in filter && t.mint !== filter.mint) fail('RPC_INVALID', { reason: 'TOKEN_ACCOUNT_FILTER' });
    return { address, mint: t!.mint, owner, amount: t!.amount };
  });
}

// ---------------------------------------------------------------------------------------------------------------- position discovery
/** One vault position NFT held by the owner. Only pinned vaults are manageable, and only when the NFT is in the owner's ATA and not liquidated. */
export type JupiterLendPositionNft = { vaultId: number; nftId: number; position: string; positionMint: string; tokenAccount: string; inAssociatedAccount: boolean;
  pinned: boolean; liquidated: boolean | null; manageable: boolean; decoded: JupiterPosition };
/**
 * Whether a classic SPL mint can be a vault position NFT: initialized, decimals 0, supply 1, no mint and no freeze authority (every position
 * mint read on mainnet; ordinary Metaplex NFTs keep their master-edition authorities). A cheap pre-filter only: identity is proven by the
 * Position PDA below.
 */
export function jupiterLendPositionMintShape(raw: RawSolanaAccount): boolean {
  return !!raw && raw.owner === S.token && raw.data.length === 82 && raw.data[45] === 1 && raw.data[44] === 0 && r64(raw.data, 36) === 1n && r32(raw.data, 0) === 0 &&
    r32(raw.data, 46) === 0;
}
/**
 * Whether a mint's Metaplex metadata allows it to be a vault position NFT. Early positions (vault 1 nft 1 and 7, vault 2 nft 1 on mainnet) have
 * no metadata, so a missing (or never-allocated) metadata account keeps the candidate; present metadata must be MetadataV1 whose update
 * authority is the vaults program's `vault_admin` PDA and whose mint is this mint (every later position: vault 1 nft 11161, vault 8 nft 3518).
 */
export function jupiterLendPositionMetadataAllows(raw: RawSolanaAccount, mint: string): boolean {
  if (!raw || raw.owner === S.system && raw.data.length === 0) return true;
  return raw.owner === S.metadata && raw.data.length >= 65 && raw.data[0] === 4 && key(raw.data, 1) === JL.vaultAdmin && key(raw.data, 33) === mint;
}
async function positionNfts(rpc: SolanaRpc, profile: SolanaLendingProfile, owner: string, rows: readonly TokenAccountRow[]): Promise<JupiterLendPositionNft[]> {
  const candidates = rows.filter(r => r.amount === 1n);
  if (!candidates.length) return [];
  const { accounts: mints } = await readAccounts(rpc, candidates.map(c => c.mint));
  const shaped = candidates.filter(c => jupiterLendPositionMintShape(mints.get(c.mint) ?? null));
  const { accounts: metadata } = shaped.length ? await readAccounts(rpc, shaped.map(c => jupiterLendPda.metadata(c.mint))) : { accounts: new Map<string, RawSolanaAccount>() };
  const nfts = shaped.filter(c => jupiterLendPositionMetadataAllows(metadata.get(jupiterLendPda.metadata(c.mint)) ?? null, c.mint));
  // Only mints that can still be position NFTs count toward the bound on getProgramAccounts lookups (an explicit position address needs none).
  if (nfts.length > POSITION_DISCOVERY_LIMIT) fail('POSITION_DISCOVERY_LIMIT', { candidates: nfts.length });
  const found = await Promise.all(nfts.map(async c => {
    // An RPC that refuses (or fails) the owner-scoped lookup leaves the vault positions undiscovered: never "no position" (DEFAULT fails closed).
    const listed = await request(rpc, 'getProgramAccounts', [JL.vaults, { encoding: 'base64', commitment: 'confirmed', filters: [{ dataSize: A.position.size },
      { memcmp: { offset: 14, bytes: c.mint } }] }], 'POSITION_DISCOVERY_UNAVAILABLE');
    const list = Array.isArray(listed) ? listed : listed && typeof listed === 'object' && Array.isArray((listed as Record<string, unknown>).value) ? (listed as { value: unknown[] }).value : fail('RPC_INVALID');
    if (list.length > 1) fail('RPC_INVALID', { reason: 'POSITION_MINT_DUPLICATE' });
    if (!list.length) return null;
    let address: string, raw: RawSolanaAccount;
    try { const row = solanaRecord(list[0], 'X'); address = solanaAddress(row.pubkey); raw = decodeRpcAccount(row.account); } catch (cause) { return fail('RPC_INVALID', cause); }
    const decoded = decodeJupiterPosition(owned(raw, JL.vaults, 'Position'));
    // A Position is only trusted when it is the vaults-program PDA of its own (vault, nft) and its mint is that pair's position mint.
    if (decoded.positionMint !== c.mint || jupiterLendPda.position(decoded.vaultId, decoded.nftId) !== address || jupiterLendPda.positionMint(decoded.vaultId, decoded.nftId) !== c.mint) return null;
    const pinned = profile.markets.some(m => m.product === 'JUPITER_VAULT' && m.vaultId === decoded.vaultId);
    return { vaultId: decoded.vaultId, nftId: decoded.nftId, position: address, positionMint: c.mint, tokenAccount: c.address,
      inAssociatedAccount: c.address === associatedTokenAddress(owner, c.mint, S.token, S.associatedToken), pinned, liquidated: null, manageable: false, decoded };
  }));
  const positions = found.filter((p): p is NonNullable<typeof p> => p !== null);
  const ticks = positions.filter(p => p.pinned && !isSupplyOnly(p.decoded));
  const { accounts } = ticks.length ? await readAccounts(rpc, ticks.map(p => jupiterLendPda.tick(p.vaultId, p.decoded.tick))) : { accounts: new Map<string, RawSolanaAccount>() };
  return positions.map(p => {
    let liquidated: boolean | null = p.pinned ? false : null;
    if (p.pinned && !isSupplyOnly(p.decoded)) {
      const raw = accounts.get(jupiterLendPda.tick(p.vaultId, p.decoded.tick));
      try { liquidated = tickLiquidated(decodeJupiterTick(owned(raw, JL.vaults, 'Tick')), p.decoded, p.vaultId); } catch { liquidated = null; }
    }
    return { ...p, liquidated, manageable: p.pinned && p.inAssociatedAccount && liquidated === false };
  }).sort((a, b) => a.vaultId - b.vaultId || a.nftId - b.nftId);
}
const isSupplyOnly = (p: Pick<JupiterPosition, 'isSupplyOnly' | 'tick'>) => p.isSupplyOnly || p.tick === JUPITER_LEND_TICKS.init;
function tickLiquidated(tick: JupiterTick, position: JupiterPosition, vaultId: number): boolean {
  if (tick.vaultId !== vaultId || tick.tick !== position.tick) fail('ACCOUNT_INVALID', { account: 'Tick' });
  return tick.isLiquidated || tick.totalIds > position.tickId;
}
/** Every vault position NFT the owner holds (pinned or not), with the manageable flag; positions in other vaults are never managed. */
export async function discoverJupiterLendVaultPositionNfts(rpc: SolanaRpc, profile: SolanaLendingProfile, owner: string): Promise<JupiterLendPositionNft[]> {
  return positionNfts(rpc, profile, solanaAddress(owner), await ownerTokenAccounts(rpc, solanaAddress(owner), { programId: S.token }));
}

// ---------------------------------------------------------------------------------------------------------------- chain state per product
type EarnState = { slot: number; lending: JupiterLending; reserve: JupiterTokenReserve; supplyPosition: JupiterUserSupplyPosition; rewards: JupiterRewardsRateModel;
  fTokenSupply: bigint; liquidityBalance: bigint; liquidityExchange: { supplyExchangePrice: bigint; borrowExchangePrice: bigint }; exchangePrice: bigint; withdrawable: bigint;
  accounts: Map<string, RawSolanaAccount> };
function earnKeys(market: JupiterEarnMarket) {
  return [market.lending, market.tokenReserve, market.supplyPosition, market.rewardsRateModel, market.fTokenMint, market.liquidityVault];
}
/** The pinned Earn market as the chain reports it; every relation must equal the registry pins and the official PDA derivations. */
function earnState(market: JupiterEarnMarket, slot: number, accounts: Map<string, RawSolanaAccount>, nowSeconds: bigint): EarnState {
  const lending = decodeJupiterLending(owned(accounts.get(market.lending), JL.lending, 'Lending'));
  const reserve = decodeJupiterTokenReserve(owned(accounts.get(market.tokenReserve), JL.liquidity, 'TokenReserve'));
  const supplyPosition = decodeJupiterUserSupplyPosition(owned(accounts.get(market.supplyPosition), JL.liquidity, 'UserSupplyPosition'));
  const rewards = decodeJupiterRewardsRateModel(owned(accounts.get(market.rewardsRateModel), JL.rewardsRateModel, 'LendingRewardsRateModel'));
  const fToken = splMint(accounts.get(market.fTokenMint) ?? null, 'jlTokenMint');
  const vault = splTokenAccount(accounts.get(market.liquidityVault) ?? null, 'LiquidityVault');
  const mint = market.asset.mint;
  if (lending.mint !== mint || lending.fTokenMint !== market.fTokenMint || lending.rewardsRateModel !== market.rewardsRateModel ||
      lending.tokenReservesLiquidity !== market.tokenReserve || lending.supplyPositionOnLiquidity !== market.supplyPosition || lending.decimals !== market.asset.decimals ||
      reserve.mint !== mint || reserve.vault !== market.liquidityVault || supplyPosition.protocol !== market.lending || supplyPosition.mint !== mint || rewards.mint !== mint ||
      fToken.decimals !== market.asset.decimals || !vault || vault.mint !== mint || vault.owner !== jupiterLendPda.liquidity() ||
      jupiterLendPda.fTokenMint(mint) !== market.fTokenMint || jupiterLendPda.lending(mint, market.fTokenMint) !== market.lending ||
      jupiterLendPda.tokenReserve(mint) !== market.tokenReserve || jupiterLendPda.userSupplyPosition(mint, market.lending) !== market.supplyPosition ||
      jupiterLendPda.rewardsRateModel(mint) !== market.rewardsRateModel || liquidityVaultOf(mint, tokenProgramOf(market.asset.program)) !== market.liquidityVault)
    fail('MARKET_MISMATCH', { market: market.id });
  if (supplyPosition.status !== 0) fail('MARKET_PAUSED', { market: market.id });
  const liquidityExchange = jupiterLiquidityExchangePrices(reserve, nowSeconds);
  const exchangePrice = jupiterEarnExchangePrice(lending, rewards, fToken.supply, liquidityExchange.supplyExchangePrice, nowSeconds);
  const withdrawable = jupiterWithdrawable(supplyPosition, liquidityExchange.supplyExchangePrice, vault!.amount, nowSeconds);
  return { slot, lending, reserve, supplyPosition, rewards, fTokenSupply: fToken.supply, liquidityBalance: vault!.amount, liquidityExchange, exchangePrice, withdrawable, accounts };
}
type VaultState = { slot: number; config: JupiterVaultConfig; state: JupiterVaultState; metadata: JupiterVaultMetadata; supplyReserve: JupiterTokenReserve;
  borrowReserve: JupiterTokenReserve; supplyPosition: JupiterUserSupplyPosition; borrowPosition: JupiterUserBorrowPosition; supplyLiquidity: bigint;
  borrowLiquidity: bigint; prices: JupiterVaultExchangePrices; accounts: Map<string, RawSolanaAccount> };
function vaultKeys(market: JupiterVaultMarket) {
  const c = market.collateral.mint, d = market.debt.mint, id = market.vaultId;
  return [market.vaultConfig, jupiterLendPda.vaultState(id), jupiterLendPda.vaultMetadata(id), jupiterLendPda.tokenReserve(c), jupiterLendPda.tokenReserve(d),
    jupiterLendPda.userSupplyPosition(c, market.vaultConfig), jupiterLendPda.userBorrowPosition(d, market.vaultConfig),
    liquidityVaultOf(c, tokenProgramOf(market.collateral.program)), liquidityVaultOf(d, tokenProgramOf(market.debt.program))];
}
/** The pinned T1 vault as the chain reports it: ids, mints, programs, decimals and Liquidity positions must match; borrow fee must be zero. */
function vaultState(market: JupiterVaultMarket, slot: number, accounts: Map<string, RawSolanaAccount>, nowSeconds: bigint): VaultState {
  const [configKey, stateKey, metadataKey, supplyReserveKey, borrowReserveKey, supplyPositionKey, borrowPositionKey, supplyVaultKey, borrowVaultKey] = vaultKeys(market) as
    [string, string, string, string, string, string, string, string, string];
  const config = decodeJupiterVaultConfig(owned(accounts.get(configKey), JL.vaults, 'VaultConfig'));
  const state = decodeJupiterVaultState(owned(accounts.get(stateKey), JL.vaults, 'VaultState'));
  const metadata = decodeJupiterVaultMetadata(owned(accounts.get(metadataKey), JL.vaults, 'VaultMetadata'));
  const supplyReserve = decodeJupiterTokenReserve(owned(accounts.get(supplyReserveKey), JL.liquidity, 'TokenReserve'));
  const borrowReserve = decodeJupiterTokenReserve(owned(accounts.get(borrowReserveKey), JL.liquidity, 'TokenReserve'));
  const supplyPosition = decodeJupiterUserSupplyPosition(owned(accounts.get(supplyPositionKey), JL.liquidity, 'UserSupplyPosition'));
  const borrowPosition = decodeJupiterUserBorrowPosition(owned(accounts.get(borrowPositionKey), JL.liquidity, 'UserBorrowPosition'));
  const supplyVault = splTokenAccount(accounts.get(supplyVaultKey) ?? null, 'LiquiditySupplyVault'), borrowVault = splTokenAccount(accounts.get(borrowVaultKey) ?? null, 'LiquidityBorrowVault');
  const id = market.vaultId, c = market.collateral, d = market.debt;
  if (config.vaultId !== id || state.vaultId !== id || metadata.vaultId !== id || jupiterLendPda.vaultConfig(id) !== market.vaultConfig || config.supplyToken !== c.mint ||
      config.borrowToken !== d.mint || config.liquidityProgram !== JL.liquidity || config.oracleProgram !== JL.oracle || metadata.supplyMintDecimals !== c.decimals ||
      metadata.borrowMintDecimals !== d.decimals || supplyReserve.mint !== c.mint || borrowReserve.mint !== d.mint || supplyPosition.protocol !== market.vaultConfig ||
      supplyPosition.mint !== c.mint || borrowPosition.protocol !== market.vaultConfig || borrowPosition.mint !== d.mint || !supplyVault || !borrowVault ||
      supplyVault.mint !== c.mint || borrowVault.mint !== d.mint || supplyReserve.vault !== supplyVaultKey || borrowReserve.vault !== borrowVaultKey)
    fail('MARKET_MISMATCH', { market: market.id });
  // operate is T1 only (vault_type 0 legacy or 1); smart vaults need operate_dex. A non-zero borrow fee has unverified units: fail closed.
  if (config.vaultType > 1 || config.borrowFee !== 0 || d.native) fail('VAULT_UNSUPPORTED', { vaultType: config.vaultType, borrowFee: config.borrowFee });
  if (supplyPosition.status !== 0 || borrowPosition.status !== 0) fail('MARKET_PAUSED', { market: market.id });
  const prices = jupiterVaultExchangePrices(config, state, supplyReserve, borrowReserve, nowSeconds);
  return { slot, config, state, metadata, supplyReserve, borrowReserve, supplyPosition, borrowPosition, supplyLiquidity: supplyVault!.amount, borrowLiquidity: borrowVault!.amount,
    prices, accounts };
}
async function vaultOracle(rpc: SolanaRpc, v: VaultState): Promise<JupiterOracle> {
  const { accounts } = await readAccounts(rpc, [v.config.oracle]);
  return decodeJupiterOracle(owned(accounts.get(v.config.oracle), JL.oracle, 'Oracle'));
}
const bps = (perMille: number) => perMille * 10;
function vaultView(market: JupiterVaultMarket, v: Pick<VaultState, 'config'>, position: { address: string | null; nftId: number | null; positionMint: string | null; exists: boolean },
  amounts: Pick<JupiterPositionAmounts, 'collateral' | 'debt'>, oraclePrice: bigint | null, slot: number, source: JupiterVaultPositionView['source']): JupiterVaultPositionView {
  const c = market.collateral, d = market.debt;
  return { model: 'JUPITER_VAULT', vaultId: market.vaultId, position: position.address, nftId: position.nftId, positionMint: position.positionMint, exists: position.exists,
    collateral: { mint: c.mint, symbol: c.symbol, decimals: c.decimals, amount: amounts.collateral.toString() },
    debt: { mint: d.mint, symbol: d.symbol, decimals: d.decimals, amount: amounts.debt.toString() }, oraclePrice: oraclePrice?.toString() ?? null,
    debtRatioBps: oraclePrice === null ? null : jupiterDebtRatioBps(amounts.collateral, amounts.debt, c.decimals, d.decimals, oraclePrice),
    collateralFactorBps: bps(v.config.collateralFactor), liquidationThresholdBps: bps(v.config.liquidationThreshold),
    liquidationMaxLimitBps: bps(v.config.liquidationMaxLimit), slot, source };
}
function earnView(market: JupiterEarnMarket, shareAccount: string | null, shares: bigint, exchangePrice: bigint, slot: number, source: JupiterEarnPositionView['source']): JupiterEarnPositionView {
  return { model: 'JUPITER_EARN', fTokenMint: market.fTokenMint, shareAccount, shares: shares.toString(), underlying: { mint: market.asset.mint, symbol: market.asset.symbol,
    decimals: market.asset.decimals, amount: jupiterEarnRedeemAssets(shares, exchangePrice).toString() }, exchangePrice: exchangePrice.toString(), slot, source };
}

// ---------------------------------------------------------------------------------------------------------------- provider (vault operate)
export type JupiterLendOperateResponse = { readonly nftId: number; readonly instructions: readonly SolanaInstruction[]; readonly addressLookupTableAddresses: readonly string[] };
const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : fail('PROVIDER_RESPONSE_INVALID');
function providerInstruction(value: unknown): SolanaInstruction {
  const ix = record(value);
  if (!Array.isArray(ix.accounts) || ix.accounts.length > 80 || typeof ix.data !== 'string') fail('PROVIDER_RESPONSE_INVALID');
  try {
    return { programId: solanaAddress(ix.programId), data: fromBase64(ix.data, 1024), accounts: (ix.accounts as unknown[]).map(a => { const m = record(a);
      if (typeof m.isSigner !== 'boolean' || typeof m.isWritable !== 'boolean') fail('PROVIDER_RESPONSE_INVALID');
      return { pubkey: solanaAddress(m.pubkey), isSigner: m.isSigner as boolean, isWritable: m.isWritable as boolean }; }) };
  } catch (cause) { return fail('PROVIDER_RESPONSE_INVALID', cause); }
}
/** Structural parse of `POST /borrow/operate-instructions` (`{nftId, instructions, addressLookupTableAddresses}`); nothing is trusted yet. */
export function parseJupiterLendOperateResponse(value: unknown): JupiterLendOperateResponse {
  const r = record(value);
  if (!Number.isSafeInteger(r.nftId) || (r.nftId as number) < 1 || (r.nftId as number) > 0xffff_ffff || !Array.isArray(r.instructions) || r.instructions.length < 1 ||
      r.instructions.length > 10 || !Array.isArray(r.addressLookupTableAddresses) || r.addressLookupTableAddresses.length > 4) fail('PROVIDER_RESPONSE_INVALID');
  let tables: string[];
  try { tables = (r.addressLookupTableAddresses as unknown[]).map(solanaAddress); } catch (cause) { return fail('PROVIDER_RESPONSE_INVALID', cause); }
  return { nftId: r.nftId as number, instructions: (r.instructions as unknown[]).map(providerInstruction), addressLookupTableAddresses: tables };
}
const OPERATE_FIXED_ACCOUNTS = 35;
/** The vaults-program accounts of a response whose identity is proven from chain state (ticks, tick ids, branches). Read them, then inspect. */
export function jupiterLendOperateReadSet(value: unknown): string[] {
  const parsed = parseJupiterLendOperateResponse(value), operate = parsed.instructions[parsed.instructions.length - 1]!;
  if (operate.accounts.length < OPERATE_FIXED_ACCOUNTS || operate.data.length !== 49) return [];
  const n0 = operate.data[46]!, n1 = operate.data[47]!;
  return [...new Set([13, 14, 16, 17, ...Array.from({ length: n1 }, (_, i) => OPERATE_FIXED_ACCOUNTS + n0 + i)].map(i => operate.accounts[i]?.pubkey).filter((k): k is string => !!k))];
}
export type JupiterLendOperateExpectation = {
  readonly owner: string; readonly market: JupiterVaultMarket; readonly config: JupiterVaultConfig; readonly state: JupiterVaultState; readonly metadata: JupiterVaultMetadata;
  readonly oracle: JupiterOracle;
  /** The bound position; `exists` false for a new position (nft = VaultState.next_position_id). A new or INIT-tick position operates from MIN_TICK, tick id 0. */
  readonly position: { readonly exists: boolean; readonly nftId: number; readonly tick: number; readonly tickId: number };
  /** Signed native amounts the intent requires (`JUPITER_LEND_I128_MIN` = all). */
  readonly newCol: bigint; readonly newDebt: bigint;
  /** Chain reads of `jupiterLendOperateReadSet(response)` (missing accounts may be absent or null). */
  readonly accounts: ReadonlyMap<string, RawSolanaAccount>;
};
export type JupiterLendOperateInspection = { readonly nftId: number; readonly position: string; readonly positionMint: string; readonly positionTokenAccount: string;
  readonly initPosition: boolean; readonly instructions: readonly SolanaInstruction[]; readonly names: readonly string[]; readonly lookupTable: string;
  readonly newCol: bigint; readonly newDebt: bigint; readonly currentTick: number; readonly finalTick: number;
  readonly created: readonly { readonly kind: 'POSITION' | 'TICK' | 'BRANCH'; readonly address: string }[];
  /** Provider ATA creations for the owner's own supply/borrow ATAs that FloFi replaced with its own CreateIdempotent. */
  readonly replacedSetup: number };
const unexpected = (reason: string, extra: Record<string, unknown> = {}): never => fail('PROVIDER_INSTRUCTION_UNEXPECTED', { reason, ...extra });
function expectAccounts(ix: SolanaInstruction, expected: readonly (readonly [string, boolean, boolean])[], reason: string, code = 'PROVIDER_INSTRUCTION_UNEXPECTED'): void {
  if (ix.accounts.length !== expected.length) unexpected(reason, { accounts: ix.accounts.length });
  expected.forEach(([pubkey, signer, writable], i) => { const a = ix.accounts[i]!;
    if (a.pubkey !== pubkey || a.isSigner !== signer || a.isWritable !== writable) fail(code, { reason, index: i }); });
}
/**
 * FloFi never trusts the provider. The official order (@jup-ag/lend 1.0.0 `getOperateIx`: `[initPositionIx, ...preIxs, ...wrapIxs, ...otherIxs,
 * operateIx]`) is enforced as exactly `init_position?, [init_tick | init_tick_id_liquidation | init_branch]*, operate` from the vaults program, plus
 * at most the official API's ATA creation for the owner's own supply/borrow ATA anywhere before `operate` (FloFi drops it and creates both ATAs
 * itself, idempotently, ahead of these instructions). Exact discriminators and data, the intent's signed amounts and the reviewed position, every
 * deterministic account re-derived, every tick/branch account proven to be a vaults-program PDA of this vault (on chain, or created by a helper
 * here), every tick_has_debt account one of this vault's bitmap PDAs, oracle = VaultConfig.oracle with Oracle.sources in order, ALT =
 * VaultMetadata.lookup_table.
 */
export function inspectJupiterLendOperate(value: unknown, expected: JupiterLendOperateExpectation): JupiterLendOperateInspection {
  const parsed = parseJupiterLendOperateResponse(value), { owner, market, config, state, metadata, oracle } = expected, id = market.vaultId, V = JL.vaults;
  const supplyMint = config.supplyToken, borrowMint = config.borrowToken, supplyProgram = tokenProgramOf(market.collateral.program), borrowProgram = tokenProgramOf(market.debt.program);
  if (supplyMint !== market.collateral.mint || borrowMint !== market.debt.mint) fail('MARKET_MISMATCH');
  if (parsed.instructions.some(ix => ix.accounts.some(a => a.isSigner && a.pubkey !== owner))) fail('PROVIDER_SIGNER_UNEXPECTED');
  if (parsed.addressLookupTableAddresses.length !== 1 || parsed.addressLookupTableAddresses[0] !== metadata.lookupTable) fail('PROVIDER_LOOKUP_TABLE_MISMATCH');
  const nftId = expected.position.exists ? expected.position.nftId : state.nextPositionId;
  if (parsed.nftId !== nftId) fail('PROVIDER_POSITION_MISMATCH', { nftId: parsed.nftId, expected: nftId });
  const position = jupiterLendPda.position(id, nftId), positionMint = jupiterLendPda.positionMint(id, nftId);
  const positionTokenAccount = associatedTokenAddress(owner, positionMint, S.token, S.associatedToken);
  const ownerSupply = associatedTokenAddress(owner, supplyMint, supplyProgram, S.associatedToken), ownerBorrow = associatedTokenAddress(owner, borrowMint, borrowProgram, S.associatedToken);
  const chain = (address: string) => expected.accounts.get(address) ?? null;
  const kept: SolanaInstruction[] = [], names: string[] = [], created: { kind: 'POSITION' | 'TICK' | 'BRANCH'; address: string }[] = [];
  const helperTicks = new Map<string, number>(), helperTickIds = new Map<string, { tick: number; totalIds: number }>(), helperBranches = new Map<string, number>();
  let initPosition = false, replacedSetup = 0;
  const last = parsed.instructions.length - 1;
  parsed.instructions.forEach((ix, index) => {
    const disc = hex(ix.data.slice(0, 8));
    if (ix.programId === S.associatedToken && index < last) {
      // The official API may add the owner's ATA creation; FloFi creates the owner's supply and borrow ATAs itself (idempotently), so an exact match is replaced.
      const mint = ix.accounts[3]?.pubkey, program = mint === supplyMint ? supplyProgram : mint === borrowMint ? borrowProgram : null;
      if (program === null || !(ix.data.length === 0 || ix.data.length === 1 && (ix.data[0] === 0 || ix.data[0] === 1))) unexpected('SETUP');
      expectAccounts(ix, [[owner, true, true], [mint === supplyMint ? ownerSupply : ownerBorrow, false, true], [owner, false, false], [mint!, false, false], [S.system, false, false],
        [program!, false, false]], 'SETUP');
      replacedSetup++; return;
    }
    if (ix.programId !== V) unexpected('PROGRAM', { programId: ix.programId });
    if (index === last) { if (disc !== JL.instructions.operate) unexpected('OPERATE_LAST'); return; }
    if (disc === JL.instructions.initPosition) {
      if (initPosition || expected.position.exists) unexpected('INIT_POSITION');
      if (ix.data.length !== 14 || r16(ix.data, 8) !== id || r32(ix.data, 10) !== nftId) fail('PROVIDER_POSITION_MISMATCH', { reason: 'INIT_POSITION_ARGS' });
      expectAccounts(ix, [[owner, true, true], [jupiterLendPda.vaultAdmin(), false, false], [jupiterLendPda.vaultState(id), false, true], [position, false, true],
        [positionMint, false, true], [positionTokenAccount, false, true], [jupiterLendPda.metadata(positionMint), false, true], [S.token, false, false],
        [S.associatedToken, false, false], [S.system, false, false], [S.instructions, false, false], [S.metadata, false, false], [S.rent, false, false]], 'INIT_POSITION',
        'PROVIDER_POSITION_MISMATCH');
      initPosition = true; created.push(...[position, positionMint, positionTokenAccount, jupiterLendPda.metadata(positionMint)].map(address => ({ kind: 'POSITION' as const, address })));
      kept.push(ix); names.push('init-position'); return;
    }
    if (kept.length - (initPosition ? 1 : 0) >= MAX_HELPERS) unexpected('TOO_MANY_HELPERS');
    if (disc === JL.instructions.initTick) {
      if (ix.data.length !== 14 || r16(ix.data, 8) !== id) unexpected('INIT_TICK_ARGS');
      const tick = ri32(ix.data, 10), address = jupiterLendPda.tick(id, tick);
      expectAccounts(ix, [[owner, true, true], [market.vaultConfig, false, false], [address, false, true], [S.system, false, false]], 'INIT_TICK');
      helperTicks.set(address, tick); created.push({ kind: 'TICK', address }); kept.push(ix); names.push('init-tick'); return;
    }
    if (disc === JL.instructions.initTickIdLiquidation) {
      if (ix.data.length !== 18 || r16(ix.data, 8) !== id) unexpected('INIT_TICK_ID_ARGS');
      const tick = ri32(ix.data, 10), totalIds = r32(ix.data, 14), address = jupiterLendPda.tickIdLiquidation(id, tick, totalIds);
      expectAccounts(ix, [[owner, true, true], [jupiterLendPda.tick(id, tick), false, false], [address, false, true], [S.system, false, false]], 'INIT_TICK_ID');
      helperTickIds.set(address, { tick, totalIds }); created.push({ kind: 'TICK', address }); kept.push(ix); names.push('init-tick-id-liquidation'); return;
    }
    if (disc === JL.instructions.initBranch) {
      if (ix.data.length !== 14 || r16(ix.data, 8) !== id) unexpected('INIT_BRANCH_ARGS');
      const branchId = r32(ix.data, 10), address = jupiterLendPda.branch(id, branchId);
      expectAccounts(ix, [[owner, true, true], [market.vaultConfig, false, false], [address, false, true], [S.system, false, false]], 'INIT_BRANCH');
      helperBranches.set(address, branchId); created.push({ kind: 'BRANCH', address }); kept.push(ix); names.push('init-branch'); return;
    }
    unexpected('DISCRIMINATOR', { discriminator: disc });
  });
  if (initPosition !== !expected.position.exists) fail('PROVIDER_POSITION_MISMATCH', { reason: 'INIT_POSITION' });
  if (initPosition && names[0] !== 'init-position') unexpected('INIT_POSITION_ORDER');
  const operate = parsed.instructions[last]!, data = operate.data;
  if (data.length !== 49) unexpected('OPERATE_DATA');
  const newCol = readI128(data, 8), newDebt = readI128(data, 24);
  if (newCol !== expected.newCol || newDebt !== expected.newDebt) fail('PROVIDER_AMOUNT_MISMATCH', { newCol: newCol.toString(), newDebt: newDebt.toString() });
  // transfer_type Some(Direct) = 01 01; remaining_accounts_indices: Borsh bytes of exactly 3 counts.
  if (data[40] !== 1 || data[41] !== 1 || r32(data, 42) !== 3) unexpected('OPERATE_ARGS');
  const [n0, n1, n2] = [data[46]!, data[47]!, data[48]!];
  if (n0 !== oracle.sources.length) fail('PROVIDER_ORACLE_MISMATCH', { sources: n0 });
  if (n1 > 16 || n2 < 1 || n2 > 32 || operate.accounts.length !== OPERATE_FIXED_ACCOUNTS + n0 + n1 + n2) unexpected('OPERATE_REMAINING');
  // The official builder (@jup-ag/lend 1.0.0 getOperateContext): a new position, or one whose tick is INIT (supply only, including one that had
  // debt and was fully repaid, whose stored tick_id is then non-zero), operates from MIN_TICK with tick id 0; otherwise its own tick and tick_id.
  const fromInit = !expected.position.exists || expected.position.tick === JUPITER_LEND_TICKS.init;
  const currentTick = fromInit ? JUPITER_LEND_TICKS.min : expected.position.tick, currentTickId = fromInit ? 0 : expected.position.tickId;
  // A tick account is this vault's: created by a helper here (its PDA from the helper's args), or a vaults-program Tick on chain whose own (vault, tick) derive it.
  const tickOf = (address: string): { tick: number; totalIds: number } | null => {
    const helper = helperTicks.get(address);
    if (helper !== undefined) return { tick: helper, totalIds: 0 };
    const raw = chain(address);
    // Lamports pre-funded at a tick PDA (anyone can send them) do not make it a tick: such an address is read like an absent one.
    if (allocated(raw ?? undefined)) {
      try { const t = decodeJupiterTick(owned(raw!, V, 'Tick')); return t.vaultId === id && jupiterLendPda.tick(id, t.tick) === address ? { tick: t.tick, totalIds: t.totalIds } : null; }
      catch { return null; }
    }
    return address === jupiterLendPda.tick(id, JUPITER_LEND_TICKS.min) ? { tick: JUPITER_LEND_TICKS.min, totalIds: 0 } : null;
  };
  const finalTickAddress = operate.accounts[14]?.pubkey ?? unexpected('OPERATE_ACCOUNTS'), final = tickOf(finalTickAddress);
  if (!final) fail('PROVIDER_ACCOUNT_FOREIGN', { index: 14 });
  const finalTickId = jupiterLendPda.tickIdLiquidation(id, final!.tick, final!.totalIds), currentTickIdPda = jupiterLendPda.tickIdLiquidation(id, currentTick, currentTickId);
  // Helpers may only create the current or final tick (and tick id) of this very operate (the official SDK's conditional initialization).
  if ([...helperTickIds.keys()].some(k => k !== finalTickId && k !== currentTickIdPda)) fail('PROVIDER_ACCOUNT_FOREIGN', { reason: 'TICK_ID_HELPER' });
  if ([...helperTicks.keys()].some(k => k !== finalTickAddress && k !== jupiterLendPda.tick(id, currentTick))) fail('PROVIDER_ACCOUNT_FOREIGN', { reason: 'TICK_HELPER' });
  // The new branch: branch_liquidated ? total_branch_id + 1 : current_branch_id; it must exist on chain as this vault's branch or be created here.
  const branchId = state.branchLiquidated ? state.totalBranchId + 1 : state.currentBranchId, branch = jupiterLendPda.branch(id, branchId);
  const branchOk = (address: string) => {
    if (helperBranches.has(address)) return true;
    const raw = chain(address);
    if (!allocated(raw ?? undefined)) return false;
    try { const b = decodeJupiterBranch(owned(raw!, V, 'Branch')); return b.vaultId === id && jupiterLendPda.branch(id, b.branchId) === address; } catch { return false; }
  };
  if ([...helperBranches.entries()].some(([address, value]) => address !== branch || value !== branchId)) fail('PROVIDER_ACCOUNT_FOREIGN', { reason: 'BRANCH_HELPER' });
  if (!branchOk(branch)) fail('PROVIDER_ACCOUNT_FOREIGN', { index: 17 });
  const liquidity = jupiterLendPda.liquidity();
  const fixed: (readonly [string, boolean, boolean])[] = [[owner, true, true], [ownerSupply, false, true], [ownerBorrow, false, true], [V, false, false], [V, false, false], [V, false, false],
    [market.vaultConfig, false, false], [jupiterLendPda.vaultState(id), false, true], [supplyMint, false, false], [borrowMint, false, false], [config.oracle, false, false],
    [position, false, true], [positionTokenAccount, false, false], [jupiterLendPda.tick(id, currentTick), false, true], [finalTickAddress, false, true],
    [currentTickIdPda, false, false], [finalTickId, false, true], [branch, false, true],
    [jupiterLendPda.tokenReserve(supplyMint), false, true], [jupiterLendPda.tokenReserve(borrowMint), false, true],
    [jupiterLendPda.userSupplyPosition(supplyMint, market.vaultConfig), false, true], [jupiterLendPda.userBorrowPosition(borrowMint, market.vaultConfig), false, true],
    [jupiterLendPda.rateModel(supplyMint), false, false], [jupiterLendPda.rateModel(borrowMint), false, false], [liquidityVaultOf(supplyMint, supplyProgram), false, true],
    [liquidityVaultOf(borrowMint, borrowProgram), false, true], [V, false, false], [V, false, false], [liquidity, false, false], [JL.liquidity, false, false], [JL.oracle, false, false],
    [supplyProgram, false, false], [borrowProgram, false, false], [S.associatedToken, false, false], [S.system, false, false]];
  fixed.forEach(([pubkey, signer, writable], i) => {
    const a = operate.accounts[i]!;
    if (a.pubkey === pubkey && a.isSigner === signer && a.isWritable === writable) return;
    fail(i === 10 ? 'PROVIDER_ORACLE_MISMATCH' : i === 11 || i === 12 ? 'PROVIDER_POSITION_MISMATCH' : [13, 15, 16, 17].includes(i) ? 'PROVIDER_ACCOUNT_FOREIGN' :
      'PROVIDER_INSTRUCTION_UNEXPECTED', { reason: 'OPERATE_ACCOUNT', index: i });
  });
  const remaining = operate.accounts.slice(OPERATE_FIXED_ACCOUNTS);
  oracle.sources.forEach((s, i) => { const a = remaining[i]!;
    if (a.pubkey !== s.source || a.isSigner || a.isWritable) fail('PROVIDER_ORACLE_MISMATCH', { reason: 'SOURCE', index: i }); });
  const branches = remaining.slice(n0, n0 + n1), tickHasDebt = remaining.slice(n0 + n1);
  if (branches.some(a => !a.isWritable || !branchOk(a.pubkey)) || new Set(branches.map(a => a.pubkey)).size !== branches.length) fail('PROVIDER_ACCOUNT_FOREIGN', { reason: 'BRANCH' });
  // Every tick_has_debt account is one of this vault's 16 bitmap PDAs, writable. The official API lists the final tick's array and the current
  // tick's array without de-duplicating them (mainnet-beta 2026-11-29: a new supply-only position and an existing one both carry the index-0
  // array twice; the program accepts the repeat), so a repeated derived array is accepted; anything not derived here is foreign.
  const debtArrays = new Set(Array.from({ length: 16 }, (_, i) => jupiterLendPda.tickHasDebt(id, i)));
  if (tickHasDebt.some(a => !a.isWritable || a.isSigner || !debtArrays.has(a.pubkey))) fail('PROVIDER_ACCOUNT_FOREIGN', { reason: 'TICK_HAS_DEBT' });
  kept.push(operate); names.push('operate');
  return { nftId, position, positionMint, positionTokenAccount, initPosition, instructions: kept, names, lookupTable: metadata.lookupTable, newCol, newDebt, currentTick,
    finalTick: final!.tick, created, replacedSetup };
}
/** The signed decimal strings the official API takes (`colAmount`/`debtAmount`). */
export const jupiterLendApiAmount = (value: bigint) => value.toString();

// ---------------------------------------------------------------------------------------------------------------- review assembly
type Watched = { address: string; role: 'OWNER' | 'ASSET' | 'SHARES' | 'POSITION_NFT' | 'WRAPPED_SOL' | 'DEBT' | 'LIQUIDITY' | 'POSITION' | 'STATE' | 'CREATED';
  mint?: string; decimals?: number; kind?: SolanaLendingSetupAccount['kind']; recoverable?: boolean };
const NAMES: Record<string, string> = { [S.associatedToken]: 'create-associated-token-account', [S.system]: 'system-transfer' };
function instructionName(ix: SolanaInstruction): string {
  if (ix.programId === S.computeBudget) return ix.data[0] === 2 ? 'set-compute-unit-limit' : 'set-compute-unit-price';
  if (ix.programId === S.token) return ix.data[0] === 17 ? 'sync-native' : ix.data[0] === 9 ? 'close-account' : 'token';
  return NAMES[ix.programId] ?? 'unknown';
}
type SimulationOutcome = { messageBytes: Uint8Array; units: number; fee: bigint; final: Awaited<ReturnType<typeof simulateSolanaMessage>>; post: Map<string, RawSolanaAccount> };
async function compileAndSimulate(rpc: SolanaRpc, profile: SolanaLendingProfile, owner: string, body: (units: number, price?: string) => SolanaInstruction[], blockhash: string,
  tables: LookupTables, watched: readonly string[]): Promise<SimulationOutcome> {
  const compile = (units: number, price?: string) => {
    try { return compileSolanaLendingMessage(owner, body(units, price), blockhash, tables, JUPITER_LEND_CODE); }
    catch (cause) { return /TOO_LARGE/.test((cause as Error).message) ? fail('TRANSACTION_TOO_LARGE', cause) : fail('TRANSACTION_INVALID', cause); }
  };
  const addresses = [...new Set(watched)];
  // The compute probe carries no priority fee; the final message carries the profile's reviewed price.
  const probe = await closed(simulateSolanaMessage(answering(rpc), compile(profile.maximumComputeUnits, '0'), addresses, JUPITER_LEND_CODE));
  const units = Math.min(profile.maximumComputeUnits, Math.ceil(probe.unitsConsumed * 1.2) + 10_000);
  const messageBytes = compile(units);
  assertMessageRoundTrip(messageBytes, body(units), owner, tables, JUPITER_LEND_CODE);
  const final = await closed(simulateSolanaMessage(answering(rpc), messageBytes, addresses, JUPITER_LEND_CODE));
  const feeAnswer = await request(rpc, 'getFeeForMessage', [toBase64(messageBytes), { commitment: 'confirmed' }]);
  let priced: Record<string, unknown>;
  try { priced = solanaRecord(feeAnswer, 'X'); } catch (cause) { return fail('FEE_UNAVAILABLE', cause); }
  if (!Number.isSafeInteger(priced.value) || (priced.value as number) <= 0) fail('FEE_UNAVAILABLE');
  return { messageBytes, units, fee: BigInt(priced.value as number), final, post: new Map(addresses.map((k, i) => [k, final.accounts[i] ?? null])) };
}
const tokenAmountOf = (raw: RawSolanaAccount, owner: string | null, mint: string, name: string): bigint | null => {
  const t = splTokenAccount(raw, name);
  if (!t) return null;
  if (t.mint !== mint || owner !== null && t.owner !== owner) fail('SIMULATED_DELTA_MISMATCH', { account: name });
  return t.amount;
};
/** Owner SOL accounting: lamports change = SOL in − SOL out − created deposits + closed refunds, with or without the fee debited by the simulator. */
function assertOwnerLamports(before: bigint, after: bigint, expectedNet: bigint, fee: bigint): void {
  const delta = after - before;
  if (delta !== expectedNet && delta !== expectedNet - fee) fail('SIMULATED_DELTA_MISMATCH', { account: 'OWNER', delta: delta.toString(), expected: expectedNet.toString() });
}
function ownerWallet(raw: RawSolanaAccount | undefined): bigint {
  if (!raw) return fail('INSUFFICIENT_SOL');
  if (raw.owner !== S.system || raw.data.length > 0) fail('OWNER_NOT_WALLET');
  return raw.lamports;
}
/**
 * A pre-existing wSOL ATA is only accepted empty: closing it would otherwise unwrap the owner's own wrapped SOL inside this transaction. Every lamport
 * at that address before the transaction (an empty account's rent, or lamports pre-funded at a not yet created address) comes back to the owner when
 * the account closes.
 */
function wrappedSolBefore(raw: RawSolanaAccount | undefined, owner: string): { exists: boolean; lamports: bigint } {
  const amount = tokenAmountOf(raw ?? null, owner, WSOL, 'WrappedSolAccount');
  if (amount === null) return { exists: false, lamports: prefundedLamports(raw) };
  if (amount > 0n) fail('WRAPPED_SOL_ACCOUNT_PRESENT');
  return { exists: true, lamports: raw!.lamports };
}
/**
 * Accounts this transaction creates and keeps: absent (or only pre-funded) before, allocated after. `lamports` is the balance the account holds once
 * created (its rent-exempt minimum, plus Metaplex's creation fee for a position's metadata); a pre-funded address keeps its lamports, so the owner
 * pays only the difference (`paid`, the reviewed account-creation cost).
 */
function setupOf(watched: readonly Watched[], pre: Map<string, RawSolanaAccount>, post: Map<string, RawSolanaAccount>): { setup: SolanaLendingSetupAccount[]; paid: bigint } {
  const rows = watched.filter(w => w.kind && !allocated(pre.get(w.address) ?? undefined) && allocated(post.get(w.address) ?? undefined));
  let paid = 0n;
  const setup = rows.map(w => {
    const lamports = post.get(w.address)!.lamports, prefunded = prefundedLamports(pre.get(w.address) ?? undefined);
    if (lamports < prefunded) fail('SIMULATED_DELTA_MISMATCH', { account: w.address });
    paid += lamports - prefunded;
    return { kind: w.kind!, address: w.address, lamports: lamports.toString(), recoverable: w.recoverable ?? false };
  });
  return { setup, paid };
}
function deltasOf(watched: readonly Watched[], owner: string, pre: Map<string, RawSolanaAccount>, post: Map<string, RawSolanaAccount>): SolanaLendingTokenDelta[] {
  return watched.filter(w => w.mint && (w.role === 'ASSET' || w.role === 'SHARES' || w.role === 'POSITION_NFT' || w.role === 'WRAPPED_SOL' || w.role === 'DEBT')).map(w => {
    const before = tokenAmountOf(pre.get(w.address) ?? null, owner, w.mint!, w.role), after = tokenAmountOf(post.get(w.address) ?? null, owner, w.mint!, w.role);
    return { account: w.address, mint: w.mint!, decimals: w.decimals!, role: w.role === 'DEBT' ? 'ASSET' : w.role as SolanaLendingTokenDelta['role'],
      before: (before ?? 0n).toString(), after: (after ?? 0n).toString(), closed: after === null && before !== null };
  });
}
const computeBudget = (profile: SolanaLendingProfile) => (units: number, price = profile.computeUnitPriceMicroLamports) => [setComputeUnitLimit(units), ...setComputeUnitPrice(price)];

/** Read-only Simulate → Review of one Jupiter Lend operation. Earn and vault are separate products: Earn never accepts borrow/repay or a position. */
export async function simulateJupiterLending(workflow: SemanticWorkflow, ownerInput: string, rpc: SolanaRpc, ports: SolanaLendingPorts, now = Date.now()): Promise<SolanaLendingReview> {
  const intent = solanaLendingIntent(workflow, ownerInput);
  if (intent.profile.protocol !== 'jupiter-lend' || intent.market.protocol !== 'jupiter-lend') fail('PROTOCOL_MISMATCH');
  await verifySolanaLendingCluster(rpc, intent.profile.genesisHash, JUPITER_LEND_CODE);
  if (intent.market.product === 'JUPITER_EARN') return simulateEarn(intent, intent.market, workflow, rpc, now);
  if (intent.market.product === 'JUPITER_VAULT') return simulateVault(intent, intent.market, workflow, rpc, ports, now);
  return fail('PRODUCT_UNSUPPORTED');
}

async function simulateEarn(intent: SolanaLendingIntent, market: JupiterEarnMarket, workflow: SemanticWorkflow, rpc: SolanaRpc, now: number): Promise<SolanaLendingReview> {
  const { profile, owner, fields, amount } = intent, op = fields.operation, nowSeconds = BigInt(Math.floor(now / 1000));
  if (op !== 'supply' && op !== 'withdraw' || intent.position !== null) fail('OPERATION_UNSUPPORTED');
  const a = jupiterEarnAccounts(market, owner), native = market.asset.native;
  const { slot, accounts } = await readAccounts(rpc, [owner, a.assetAccount, a.shareAccount, ...earnKeys(market)]);
  const e = earnState(market, slot, accounts, nowSeconds), ownerLamports = ownerWallet(accounts.get(owner) ?? undefined);
  const wsol = native ? wrappedSolBefore(accounts.get(a.assetAccount) ?? undefined, owner) : { exists: false, lamports: 0n };
  const assetBefore = native ? null : tokenAmountOf(accounts.get(a.assetAccount) ?? null, owner, market.asset.mint, 'AssetAccount');
  const sharesBefore = tokenAmountOf(accounts.get(a.shareAccount) ?? null, owner, market.fTokenMint, 'ShareAccount');
  let body: SolanaInstruction[], name: string, expectedShares: bigint | null = null;
  if (op === 'supply') {
    if ((native ? ownerLamports : assetBefore ?? 0n) < amount) fail('INSUFFICIENT_BALANCE');
    if (jupiterEarnDepositShares(amount, e.exchangePrice) === 0n) fail('AMOUNT_TOO_SMALL');
    body = [...native ? wrapSolInstructions(owner, amount) : [], createAtaIdempotent(owner, owner, market.fTokenMint, a.tokenProgram), jupiterEarnDepositInstruction(market, owner, amount),
      ...native ? [closeWrappedSolInstruction(owner)] : []];
    name = 'deposit';
  } else {
    const shares = sharesBefore ?? 0n;
    if (shares === 0n) fail('POSITION_NOT_FOUND');
    if (fields.mode === 'FULL') {
      const assets = jupiterEarnRedeemAssets(shares, e.exchangePrice);
      if (assets === 0n) fail('AMOUNT_TOO_SMALL');
      if (assets < amount) fail('INSUFFICIENT_BALANCE', { available: assets.toString() });
      if (assets > e.withdrawable) fail('LIQUIDITY_INSUFFICIENT', { withdrawable: e.withdrawable.toString() });
      expectedShares = shares; name = 'redeem';
    } else {
      if (jupiterEarnWithdrawShares(amount, e.exchangePrice) > shares) fail('INSUFFICIENT_BALANCE');
      if (amount > e.withdrawable) fail('LIQUIDITY_INSUFFICIENT', { withdrawable: e.withdrawable.toString() });
      name = 'withdraw';
    }
    body = [native ? createAtaIdempotent(owner, owner, WSOL, S.token) : createAtaIdempotent(owner, owner, market.asset.mint, a.tokenProgram),
      fields.mode === 'FULL' ? jupiterEarnRedeemInstruction(market, owner, shares) : jupiterEarnWithdrawInstruction(market, owner, amount),
      ...native ? [closeWrappedSolInstruction(owner)] : []];
  }
  const { blockhash, lastValidBlockHeight } = await latestBlockhash(rpc);
  const watched: Watched[] = [{ address: owner, role: 'OWNER' },
    { address: a.assetAccount, role: native ? 'WRAPPED_SOL' : 'ASSET', mint: market.asset.mint, decimals: market.asset.decimals, ...native ? {} : { kind: 'ASSOCIATED_TOKEN_ACCOUNT', recoverable: true } },
    { address: a.shareAccount, role: 'SHARES', mint: market.fTokenMint, decimals: market.asset.decimals, kind: 'ASSOCIATED_TOKEN_ACCOUNT', recoverable: true },
    { address: market.liquidityVault, role: 'LIQUIDITY' }, { address: market.lending, role: 'STATE' }];
  const instructions = (units: number, price?: string) => [...computeBudget(profile)(units, price), ...body];
  const sim = await compileAndSimulate(rpc, profile, owner, instructions, blockhash, {}, watched.map(w => w.address));
  const post = sim.post, pre = accounts;
  const vaultBefore = e.liquidityBalance, vaultAfter = tokenAmountOf(post.get(market.liquidityVault) ?? null, jupiterLendPda.liquidity(), market.asset.mint, 'LiquidityVault');
  if (vaultAfter === null) fail('SIMULATED_DELTA_MISMATCH', { account: 'LIQUIDITY' });
  const moved = op === 'supply' ? vaultAfter! - vaultBefore : vaultBefore - vaultAfter!;
  if (moved <= 0n || fields.mode === 'EXACT' && moved !== amount || fields.mode === 'FULL' && moved + fullWithdrawShortfall(amount) < amount)
    fail('SIMULATED_DELTA_MISMATCH', { account: 'LIQUIDITY', moved: moved.toString() });
  const sharesAfter = tokenAmountOf(post.get(a.shareAccount) ?? null, owner, market.fTokenMint, 'ShareAccount') ?? 0n;
  // Shares only get dearer: at most floor(amount / stored price) minted; at most ceil(amount / stored price) burned; a redeem burns exactly the balance.
  const stored = e.lending.tokenExchangePrice, sharesDelta = sharesAfter - (sharesBefore ?? 0n);
  if (op === 'supply' ? sharesDelta <= 0n || sharesDelta > jupiterEarnDepositShares(amount, stored)
    : expectedShares !== null ? sharesAfter !== 0n : -sharesDelta <= 0n || -sharesDelta > jupiterEarnWithdrawShares(amount, stored)) fail('SIMULATED_DELTA_MISMATCH', { account: 'SHARES' });
  const { setup, paid: created } = setupOf(watched, pre, post);
  if (native) {
    if (tokenAmountOf(post.get(a.assetAccount) ?? null, owner, WSOL, 'WrappedSolAccount') !== null) fail('SIMULATED_DELTA_MISMATCH', { account: 'WRAPPED_SOL' });
    assertOwnerLamports(ownerLamports, post.get(owner)?.lamports ?? 0n, (op === 'supply' ? -moved : moved) - created + wsol.lamports, sim.fee);
  } else {
    const assetAfter = tokenAmountOf(post.get(a.assetAccount) ?? null, owner, market.asset.mint, 'AssetAccount') ?? 0n;
    if (assetAfter - (assetBefore ?? 0n) !== (op === 'supply' ? -moved : moved)) fail('SIMULATED_DELTA_MISMATCH', { account: 'ASSET' });
    assertOwnerLamports(ownerLamports, post.get(owner)?.lamports ?? 0n, -created, sim.fee);
  }
  await assertSpendable(rpc, ownerLamports, (native && op === 'supply' ? moved : 0n) + created + sim.fee);
  const postLending = decodeJupiterLending(owned(post.get(market.lending) ?? undefined, JL.lending, 'Lending'));
  const before = earnView(market, sharesBefore === null ? null : a.shareAccount, sharesBefore ?? 0n, e.exchangePrice, slot, 'CHAIN_RECOMPUTED');
  const after = earnView(market, sharesAfter === 0n && op !== 'supply' ? null : a.shareAccount, sharesAfter, postLending.tokenExchangePrice, slot, 'SIMULATED');
  const risk: SolanaLendingRiskCheck = { model: 'NONE', policy: 'FLOFI_LIQUIDATION_MULTIPLE_2', applies: false, measuredBps: null, liquidationBps: null, limitBps: null, passed: true };
  return finish(intent, workflow, { sim, now, blockhash, lastValidBlockHeight, slot, ownerLamports, watched, pre, setup, created, before, after, risk, moved,
    position: { kind: 'JUPITER_EARN_SHARES', address: a.shareAccount, id: null, created: sharesBefore === null },
    finalInstructions: instructions(sim.units), tables: {}, programs: [{ address: JL.lending, version: '0.1.9', functionId: name }], provider: null,
    stateArtifact: { market: market.id, lending: hex(owned(accounts.get(market.lending), JL.lending, 'Lending')), exchangePrice: e.exchangePrice.toString(),
      withdrawable: e.withdrawable.toString() } });
}
async function assertSpendable(rpc: SolanaRpc, ownerLamports: bigint, spend: bigint): Promise<void> {
  const reserve = await rentExempt(rpc, 0);
  if (ownerLamports - spend < reserve) fail('INSUFFICIENT_SOL', { required: (spend + reserve).toString() });
}

type FinishInput = { sim: SimulationOutcome; now: number; blockhash: string; lastValidBlockHeight: number; slot: number; ownerLamports: bigint; watched: readonly Watched[];
  pre: Map<string, RawSolanaAccount>; setup: SolanaLendingSetupAccount[]; created: bigint; before: SolanaLendingReview['before']; after: SolanaLendingReview['after'];
  risk: SolanaLendingRiskCheck; moved: bigint; position: SolanaLendingReview['position']; finalInstructions: SolanaInstruction[]; tables: LookupTables;
  programs: { address: string; version: string; functionId: string }[]; provider: SolanaLendingReview['provider']; stateArtifact: unknown; maximumSpend?: bigint };
function finish(intent: SolanaLendingIntent, workflow: SemanticWorkflow, input: FinishInput): SolanaLendingReview {
  const { sim, now } = input, profile = intent.profile, op = intent.fields.operation, spends = op === 'supply' || op === 'repay';
  const expiresAt = new Date(now + profile.reviewTtlSeconds * 1000).toISOString(), observedAt = new Date(now).toISOString();
  const message = toBase64(sim.messageBytes), messageHash = sha256Hex(sim.messageBytes), maximumNetworkCost = sim.fee + input.created;
  // A FULL withdraw must deliver at least the authored expected amount, never more than the simulation showed (min of both; the simulation already
  // proved it is at least the authored amount), so the reconciler's minimum is what the owner authorized, not yield the protocol may not credit.
  const maximumSpend = spends ? input.maximumSpend ?? input.moved : 0n;
  const minimumReceive = spends ? 0n : intent.fields.mode === 'FULL' && input.moved > intent.amount ? intent.amount : input.moved;
  const artifacts = buildSolanaLendingArtifacts({ intent, workflow, stateArtifact: { ...input.stateArtifact as Record<string, unknown>, before: input.before, after: input.after,
    risk: input.risk }, messageHash, programs: input.programs, maximumSpend, minimumReceive, maximumNetworkCostLamports: maximumNetworkCost,
    lastValidBlockHeight: input.lastValidBlockHeight, observedAt, expiresAt, risk: input.risk });
  const instructionNames = input.finalInstructions.map(ix => ({ programId: ix.programId, name: ix.programId === JL.lending ? earnName(ix) :
    ix.programId === JL.vaults ? vaultName(ix) : instructionName(ix) }));
  return finishSolanaLendingReview(intent, workflow, { simulatedAmount: input.moved.toString(), maximumSpend: maximumSpend.toString(), minimumReceive: minimumReceive.toString(),
    position: input.position, before: input.before, after: input.after, risk: input.risk, setup: input.setup, accountCreationLamports: input.created.toString(),
    instructions: instructionNames, provider: input.provider, state: { slot: input.slot, ownerLamports: input.ownerLamports.toString() }, blockhash: input.blockhash,
    lastValidBlockHeight: input.lastValidBlockHeight, computeUnitLimit: sim.units, computeUnitPrice: profile.computeUnitPriceMicroLamports,
    estimatedFeeLamports: sim.fee.toString(), maximumNetworkCostLamports: maximumNetworkCost.toString(), message, messageHash,
    unsignedTransaction: toBase64(unsignedTransactionBytes(sim.messageBytes)), lookupTables: input.tables,
    simulationResult: { slot: input.slot, unitsConsumed: sim.final.unitsConsumed, logs: sim.final.logs, ownerLamportsBefore: input.ownerLamports.toString(),
      ownerLamportsAfter: (sim.post.get(intent.owner)?.lamports ?? 0n).toString(), tokens: deltasOf(input.watched, intent.owner, input.pre, sim.post) },
    artifacts, expiresAt });
}
const earnName = (ix: SolanaInstruction) => { const d = hex(ix.data.slice(0, 8)); return d === JL.instructions.deposit ? 'deposit' : d === JL.instructions.withdraw ? 'withdraw' : d === JL.instructions.redeem ? 'redeem' : 'unknown'; };
const vaultName = (ix: SolanaInstruction) => {
  const d = hex(ix.data.slice(0, 8)), I = JL.instructions;
  return d === I.operate ? 'operate' : d === I.initPosition ? 'init-position' : d === I.initTick ? 'init-tick' : d === I.initTickIdLiquidation ? 'init-tick-id-liquidation' :
    d === I.initBranch ? 'init-branch' : 'unknown';
};

type BoundPosition = { exists: boolean; address: string; nftId: number; positionMint: string; tokenAccount: string; decoded: JupiterPosition | null };
/** DEFAULT: the owner's single position in this vault (none: a supply opens one); explicit: it must exist, be this vault's, and its NFT be in the owner's ATA. */
async function bindPosition(rpc: SolanaRpc, intent: SolanaLendingIntent, market: JupiterVaultMarket, state: JupiterVaultState): Promise<BoundPosition> {
  const { owner, profile } = intent, op = intent.fields.operation;
  if (intent.position !== null) {
    const { accounts } = await readAccounts(rpc, [intent.position]);
    const raw = accounts.get(intent.position);
    if (!allocated(raw ?? undefined)) fail('POSITION_NOT_FOUND');
    if (raw!.owner !== JL.vaults) fail('POSITION_INVALID');
    let decoded: JupiterPosition;
    try { decoded = decodeJupiterPosition(raw!.data); } catch (cause) { return fail('POSITION_INVALID', cause); }
    if (decoded.vaultId !== market.vaultId || jupiterLendPda.position(decoded.vaultId, decoded.nftId) !== intent.position ||
        jupiterLendPda.positionMint(decoded.vaultId, decoded.nftId) !== decoded.positionMint) fail('POSITION_INVALID');
    const tokenAccount = jupiterLendPositionTokenAccount(owner, decoded.vaultId, decoded.nftId);
    const { accounts: held } = await readAccounts(rpc, [tokenAccount]);
    const t = splTokenAccount(held.get(tokenAccount) ?? null, 'PositionTokenAccount');
    if (!t || t.owner !== owner || t.mint !== decoded.positionMint || t.amount !== 1n) fail('POSITION_NOT_OWNED');
    return { exists: true, address: intent.position, nftId: decoded.nftId, positionMint: decoded.positionMint, tokenAccount, decoded };
  }
  const nfts = (await discoverJupiterLendVaultPositionNfts(rpc, profile, owner)).filter(p => p.vaultId === market.vaultId);
  if (nfts.length > 1) fail('POSITION_AMBIGUOUS', { positions: nfts.map(p => p.position) });
  if (!nfts.length) {
    if (op !== 'supply') fail('POSITION_NOT_FOUND');
    const nftId = state.nextPositionId;
    return { exists: false, address: jupiterLendPda.position(market.vaultId, nftId), nftId, positionMint: jupiterLendPda.positionMint(market.vaultId, nftId),
      tokenAccount: jupiterLendPositionTokenAccount(owner, market.vaultId, nftId), decoded: null };
  }
  const p = nfts[0]!;
  if (!p.inAssociatedAccount) fail('POSITION_NOT_OWNED');
  return { exists: true, address: p.position, nftId: p.nftId, positionMint: p.positionMint, tokenAccount: p.tokenAccount, decoded: p.decoded };
}

async function simulateVault(intent: SolanaLendingIntent, market: JupiterVaultMarket, workflow: SemanticWorkflow, rpc: SolanaRpc, ports: SolanaLendingPorts,
  now: number): Promise<SolanaLendingReview> {
  const { profile, owner, fields, amount } = intent, op = fields.operation, full = fields.mode === 'FULL', nowSeconds = BigInt(Math.floor(now / 1000));
  const c = market.collateral, d = market.debt, supplyProgram = tokenProgramOf(c.program), borrowProgram = tokenProgramOf(d.program);
  const ownerSupply = associatedTokenAddress(owner, c.mint, supplyProgram, S.associatedToken), ownerBorrow = associatedTokenAddress(owner, d.mint, borrowProgram, S.associatedToken);
  const keys = vaultKeys(market), supplyVault = keys[7]!, borrowVault = keys[8]!;
  const { slot, accounts } = await readAccounts(rpc, [owner, ownerSupply, ownerBorrow, ...keys]);
  const v = vaultState(market, slot, accounts, nowSeconds), ownerLamports = ownerWallet(accounts.get(owner) ?? undefined);
  const wsol = c.native ? wrappedSolBefore(accounts.get(ownerSupply) ?? undefined, owner) : { exists: false, lamports: 0n };
  const collateralBalance = c.native ? ownerLamports : tokenAmountOf(accounts.get(ownerSupply) ?? null, owner, c.mint, 'SupplyAccount') ?? 0n;
  const debtBalanceBefore = tokenAmountOf(accounts.get(ownerBorrow) ?? null, owner, d.mint, 'BorrowAccount');
  const bound = await bindPosition(rpc, intent, market, v.state);
  if (bound.exists) for (const [k, raw] of (await readAccounts(rpc, [bound.address, bound.tokenAccount])).accounts) accounts.set(k, raw);
  let amounts: JupiterPositionAmounts = { colRaw: 0n, debtRaw: 0n, dustRaw: 0n, netDebtRaw: 0n, supplyOnly: true, collateral: 0n, debt: 0n, dust: 0n };
  if (bound.decoded) {
    if (!isSupplyOnly(bound.decoded)) {
      const tickAddress = jupiterLendPda.tick(market.vaultId, bound.decoded.tick), { accounts: tickRead } = await readAccounts(rpc, [tickAddress]);
      if (tickLiquidated(decodeJupiterTick(owned(tickRead.get(tickAddress) ?? undefined, JL.vaults, 'Tick')), bound.decoded, market.vaultId)) fail('POSITION_LIQUIDATED');
    }
    amounts = jupiterPositionAmounts(bound.decoded, v.prices, c.decimals, d.decimals);
  }
  const [oracle, latest] = await Promise.all([vaultOracle(rpc, v), latestBlockhash(rpc)]);
  const price = await readJupiterLendOraclePrice(rpc, v.config.oracle, oracle, owner, latest.blockhash);
  const limitBps = jupiterVaultRiskLimitBps(v.config, profile.minimumLiquidationMultiple), ratioOf = (col: bigint, debt: bigint) => jupiterDebtRatioBps(col, debt, c.decimals, d.decimals, price);
  // Interest a debt can accrue between this read and landing (Review TTL plus blockhash lifetime) at the vault borrow rate, plus 2 units of rounding.
  const borrowAprBps = BigInt(Math.max(0, v.borrowReserve.borrowRate + v.config.borrowRateMagnifier));
  const accrualOf = (debt: bigint) => ceilDiv(debt * borrowAprBps * JUPITER_LEND_REPAY_ACCRUAL_SECONDS, F4 * YEAR) + 2n;
  // Intended effect, refused before the provider is asked when it cannot hold.
  let newCol = 0n, newDebt = 0n, colAfter = amounts.collateral, debtAfter = amounts.debt, repayBuffer = 0n;
  // Deposits and EXACT paybacks round up by one base unit at the exchange price of landing: FloFi asks the program for amount − 1, so the owner
  // spends amount − 1 or amount, never more than the amount they authorized (maximumSpend = amount).
  if ((op === 'supply' || op === 'repay' && !full) && amount < 2n) fail('AMOUNT_TOO_SMALL');
  if (op === 'supply') {
    if (collateralBalance < amount) fail('INSUFFICIENT_BALANCE');
    newCol = amount - 1n; colAfter += amount - 1n;
  } else if (op === 'withdraw') {
    if (amounts.collateral === 0n) fail('POSITION_EMPTY');
    if (full) {
      if (amounts.debt > 0n || amounts.netDebtRaw > 0n) fail('FULL_WITHDRAW_WITH_DEBT');
      if (amounts.collateral < amount) fail('INSUFFICIENT_BALANCE', { available: amounts.collateral.toString() });
      newCol = JUPITER_LEND_I128_MIN; colAfter = 0n;
    } else {
      if (amount > amounts.collateral) fail('INSUFFICIENT_COLLATERAL');
      newCol = -amount; colAfter -= amount;
    }
    const withdrawable = jupiterVaultWithdrawable(v.supplyPosition, v.config, v.prices.liquiditySupplyExchangePrice, v.supplyLiquidity, nowSeconds);
    if ((full ? amounts.collateral : amount) > withdrawable) fail('LIQUIDITY_INSUFFICIENT', { withdrawable: withdrawable.toString() });
  } else if (op === 'borrow') {
    if (amounts.collateral === 0n) fail('INSUFFICIENT_COLLATERAL');
    const borrowable = jupiterVaultBorrowable(v.borrowPosition, v.borrowReserve, jupiterLiquidityExchangePrices(v.borrowReserve, nowSeconds), v.borrowLiquidity, nowSeconds);
    if (amount > borrowable) fail('LIQUIDITY_INSUFFICIENT', { borrowable: borrowable.toString() });
    newDebt = amount; debtAfter += amount;
  } else {
    if (amounts.debt === 0n) fail('NO_DEBT');
    if (full) {
      // Interest accrues until landing: the ceiling must cover the debt plus the +1 rounding and the accrual bound at the protocol's maximum storable
      // rate (u16 Liquidity rate + the i16 magnifier's maximum, 983.02% APR: the vault's own magnifier can change before landing), the same bound
      // `solanaLendingFullRepayCeiling` proposes, so the payback can never take more than the ceiling. The wallet needs the debt plus accrual at the
      // current rate (a shortfall at landing makes the transaction fail; it never takes more).
      repayBuffer = jupiterLendRepayAccrualBound(amounts.debt);
      const required = jupiterLendFullRepayCeiling(amounts.debt);
      if (amount < required) fail('REPAY_CEILING_INSUFFICIENT', { required: required.toString() });
      if ((debtBalanceBefore ?? 0n) < amounts.debt + 1n + accrualOf(amounts.debt)) fail('INSUFFICIENT_BALANCE');
      newDebt = JUPITER_LEND_I128_MIN; debtAfter = 0n;
    } else {
      if (amount > amounts.debt) fail('REPAY_EXCEEDS_DEBT', { debt: amounts.debt.toString() });
      if ((debtBalanceBefore ?? 0n) < amount) fail('INSUFFICIENT_BALANCE');
      newDebt = -(amount - 1n); debtAfter -= amount - 1n;
    }
  }
  const riskApplies = (op === 'borrow' || op === 'withdraw') && debtAfter > 0n;
  const estimated = riskApplies ? ratioOf(colAfter, debtAfter) : null;
  if (riskApplies && (estimated === null || estimated > limitBps)) fail('RISK_LIMIT_EXCEEDED', { measuredBps: estimated, limitBps });
  // The official Lend API builds init_position? + operate; FloFi inspects every byte of it against chain state.
  if (!ports.jupiterLendApi) fail('PROVIDER_UNAVAILABLE');
  const observedAt = new Date(now).toISOString();
  let response: unknown;
  try { response = await ports.jupiterLendApi!(JL.operateInstructions, { vaultId: market.vaultId, positionId: bound.exists ? bound.nftId : 0, signer: owner,
    colAmount: jupiterLendApiAmount(newCol), debtAmount: jupiterLendApiAmount(newDebt) }); }
  catch (cause) {
    // The Lend API port's own closed answer (refused, rate limited, timed out, too large, malformed) stays itself; anything else is unavailability.
    if (cause instanceof Error && /^JUPITER_LEND_API_[A-Z0-9_]{2,60}$/.test(cause.message)) throw cause;
    return fail('PROVIDER_UNAVAILABLE', cause);
  }
  const { accounts: dynamic } = await readAccounts(rpc, jupiterLendOperateReadSet(response));
  const inspection = inspectJupiterLendOperate(response, { owner, market, config: v.config, state: v.state, metadata: v.metadata, oracle,
    position: { exists: bound.exists, nftId: bound.nftId, tick: bound.decoded?.tick ?? JUPITER_LEND_TICKS.init, tickId: bound.decoded?.tickId ?? 0 }, newCol, newDebt, accounts: dynamic });
  if (inspection.position !== bound.address || inspection.positionTokenAccount !== bound.tokenAccount) fail('PROVIDER_POSITION_MISMATCH');
  // The accounts the provider's helpers create (position, its mint, NFT account and metadata; ticks, tick ids, branch) as they are before: absent or
  // only pre-funded (then the owner pays just the shortfall); one that already exists would make its init fail, so it is refused here.
  const createdBefore = await readAccounts(rpc, inspection.created.map(x => x.address));
  for (const x of inspection.created) {
    const raw = createdBefore.accounts.get(x.address) ?? null;
    if (allocated(raw ?? undefined)) fail('PROVIDER_INSTRUCTION_UNEXPECTED', { reason: 'CREATES_EXISTING_ACCOUNT', account: x.address });
    accounts.set(x.address, raw);
  }
  const tables = await verifyJupiterLendLookupTable(rpc, inspection.lookupTable);
  // FloFi's own setup: both owner ATAs exist (operate names them), SOL collateral is wrapped (+1 for the protocol's rounding) and unwrapped after.
  const setupIx: SolanaInstruction[] = [];
  if (c.native) setupIx.push(...op === 'supply' ? wrapSolInstructions(owner, amount) : [createAtaIdempotent(owner, owner, WSOL, S.token)]);
  else setupIx.push(createAtaIdempotent(owner, owner, c.mint, supplyProgram));
  setupIx.push(createAtaIdempotent(owner, owner, d.mint, borrowProgram));
  const body = [...setupIx, ...inspection.instructions, ...c.native ? [closeWrappedSolInstruction(owner)] : []];
  const instructions = (units: number, priceMicro?: string) => [...computeBudget(profile)(units, priceMicro), ...body];
  const createdKinds = new Map(inspection.created.map(x => [x.address, x.kind]));
  const watched: Watched[] = [{ address: owner, role: 'OWNER' },
    { address: ownerSupply, role: c.native ? 'WRAPPED_SOL' : 'ASSET', mint: c.mint, decimals: c.decimals, ...c.native ? {} : { kind: 'ASSOCIATED_TOKEN_ACCOUNT', recoverable: true } },
    { address: ownerBorrow, role: 'DEBT', mint: d.mint, decimals: d.decimals, kind: 'ASSOCIATED_TOKEN_ACCOUNT', recoverable: true },
    { address: supplyVault, role: 'LIQUIDITY' }, { address: borrowVault, role: 'LIQUIDITY' }, { address: bound.address, role: 'POSITION', ...createdKinds.has(bound.address) ? { kind: 'POSITION' } : {} },
    { address: bound.tokenAccount, role: 'POSITION_NFT', mint: bound.positionMint, decimals: 0, ...createdKinds.has(bound.tokenAccount) ? { kind: 'POSITION' } : {} },
    { address: jupiterLendPda.vaultState(market.vaultId), role: 'STATE' }, { address: keys[3]!, role: 'STATE' }, { address: keys[4]!, role: 'STATE' },
    ...inspection.created.filter(x => x.address !== bound.address && x.address !== bound.tokenAccount).map(x => ({ address: x.address, role: 'CREATED' as const, kind: x.kind }))];
  const sim = await compileAndSimulate(rpc, profile, owner, instructions, latest.blockhash, tables, watched.map(w => w.address));
  const post = sim.post, liquidityOwner = jupiterLendPda.liquidity();
  const amountAt = (map: Map<string, RawSolanaAccount>, address: string, mint: string, ownerKey: string | null, nameOf: string) => tokenAmountOf(map.get(address) ?? null, ownerKey, mint, nameOf);
  const sBefore = v.supplyLiquidity, sAfter = amountAt(post, supplyVault, c.mint, liquidityOwner, 'LiquiditySupplyVault') ?? fail('SIMULATED_DELTA_MISMATCH');
  const bBefore = v.borrowLiquidity, bAfter = amountAt(post, borrowVault, d.mint, liquidityOwner, 'LiquidityBorrowVault') ?? fail('SIMULATED_DELTA_MISMATCH');
  const supplyDelta = sAfter - sBefore, borrowDelta = bAfter - bBefore;
  let moved: bigint;
  if (op === 'supply') { moved = supplyDelta; if (borrowDelta !== 0n || moved !== amount - 1n && moved !== amount) fail('SIMULATED_DELTA_MISMATCH', { account: 'LIQUIDITY' }); }
  else if (op === 'withdraw') { moved = -supplyDelta; if (borrowDelta !== 0n || moved <= 0n || !full && moved !== amount || full && moved + fullWithdrawShortfall(amount) < amount) fail('SIMULATED_DELTA_MISMATCH', { account: 'LIQUIDITY' }); }
  else if (op === 'borrow') { moved = -borrowDelta; if (supplyDelta !== 0n || moved !== amount) fail('SIMULATED_DELTA_MISMATCH', { account: 'LIQUIDITY' }); }
  else { moved = borrowDelta; if (supplyDelta !== 0n || moved <= 0n || !full && moved !== amount - 1n && moved !== amount || full && moved > amount) fail('SIMULATED_DELTA_MISMATCH', { account: 'LIQUIDITY' }); }
  const createdSetup = setupOf(watched, accounts, post), created = createdSetup.paid;
  const setup = createdSetup.setup.map(s => s.kind === 'POSITION' || s.kind === 'TICK' || s.kind === 'BRANCH' ? { ...s, recoverable: false } : s);
  // Owner token accounts move exactly as the Liquidity vaults do; nothing else of the owner's moves.
  const debtAfterBalance = amountAt(post, ownerBorrow, d.mint, owner, 'BorrowAccount') ?? 0n, debtBalanceDelta = debtAfterBalance - (debtBalanceBefore ?? 0n);
  if (debtBalanceDelta !== (op === 'borrow' ? moved : op === 'repay' ? -moved : 0n)) fail('SIMULATED_DELTA_MISMATCH', { account: 'DEBT' });
  if (c.native) {
    if (amountAt(post, ownerSupply, WSOL, owner, 'WrappedSolAccount') !== null) fail('SIMULATED_DELTA_MISMATCH', { account: 'WRAPPED_SOL' });
    assertOwnerLamports(ownerLamports, post.get(owner)?.lamports ?? 0n, (op === 'supply' ? -moved : op === 'withdraw' ? moved : 0n) - created + wsol.lamports, sim.fee);
  } else {
    const colBalanceDelta = (amountAt(post, ownerSupply, c.mint, owner, 'SupplyAccount') ?? 0n) - collateralBalance;
    if (colBalanceDelta !== (op === 'supply' ? -moved : op === 'withdraw' ? moved : 0n)) fail('SIMULATED_DELTA_MISMATCH', { account: 'ASSET' });
    assertOwnerLamports(ownerLamports, post.get(owner)?.lamports ?? 0n, -created, sim.fee);
  }
  // The wrap funds exactly the authorized amount whatever the rounding (any leftover lamport comes back when the wSOL account closes).
  await assertSpendable(rpc, ownerLamports, (c.native && op === 'supply' ? amount : 0n) + created + sim.fee);
  // The position after, from the simulated Position, VaultState and Liquidity reserves, at the operate oracle price. `operate` prices the position
  // in memory and does not store the vault exchange prices (mainnet-beta 2026-11-29: VaultState unchanged, its prices two hours old), so the
  // post-state is priced exactly like the pre-state: the stored vault prices accrued to now through the (simulated) Liquidity reserves.
  const postPosition = decodeJupiterPosition(owned(post.get(bound.address) ?? undefined, JL.vaults, 'Position'));
  if (postPosition.vaultId !== market.vaultId || postPosition.nftId !== bound.nftId || postPosition.positionMint !== bound.positionMint) fail('SIMULATED_DELTA_MISMATCH', { account: 'POSITION' });
  if (amountAt(post, bound.tokenAccount, bound.positionMint, owner, 'PositionTokenAccount') !== 1n) fail('SIMULATED_DELTA_MISMATCH', { account: 'POSITION_NFT' });
  const postState = decodeJupiterVaultState(owned(post.get(jupiterLendPda.vaultState(market.vaultId)) ?? undefined, JL.vaults, 'VaultState'));
  const postSupplyReserve = decodeJupiterTokenReserve(owned(post.get(keys[3]!) ?? undefined, JL.liquidity, 'TokenReserve'));
  const postBorrowReserve = decodeJupiterTokenReserve(owned(post.get(keys[4]!) ?? undefined, JL.liquidity, 'TokenReserve'));
  if (postState.vaultId !== market.vaultId || postSupplyReserve.mint !== c.mint || postBorrowReserve.mint !== d.mint) fail('SIMULATED_DELTA_MISMATCH', { account: 'STATE' });
  const postTime = max(nowSeconds, max(postSupplyReserve.lastUpdateTimestamp, postBorrowReserve.lastUpdateTimestamp));
  const afterAmounts = jupiterPositionAmounts(postPosition, jupiterVaultExchangePrices(v.config, postState, postSupplyReserve, postBorrowReserve, postTime), c.decimals, d.decimals);
  // The economic effect on the position, both sides (native units, 2 units of rounding, debt interest up to the accrual bound): the operated side
  // moved by the amount, the other side stayed put. Debt operations never touch the raw collateral (it does not accrue; the program keeps it).
  const accrual = accrualOf(amounts.debt), colRawBefore = bound.decoded?.supplyAmount ?? 0n;
  // Supply and EXACT repay asked the program for amount − 1 (see above).
  const positionOk = op === 'supply' ? afterAmounts.collateral + 2n >= amounts.collateral + amount - 1n && afterAmounts.debt <= amounts.debt + accrual
    : op === 'withdraw' ? (full ? afterAmounts.collateral === 0n : afterAmounts.collateral + amount + 2n >= amounts.collateral) && afterAmounts.debt <= amounts.debt + accrual
    : op === 'borrow' ? postPosition.supplyAmount === colRawBefore && afterAmounts.debt + 2n >= amounts.debt + amount && afterAmounts.debt <= amounts.debt + amount + accrual
    : postPosition.supplyAmount === colRawBefore && (full ? afterAmounts.debt === 0n : afterAmounts.debt < amounts.debt && afterAmounts.debt + amount - 1n <= amounts.debt + accrual);
  if (!positionOk) fail('SIMULATED_DELTA_MISMATCH', { account: 'POSITION' });
  const measured = afterAmounts.debt > 0n ? ratioOf(afterAmounts.collateral, afterAmounts.debt) : 0;
  const risk: SolanaLendingRiskCheck = { model: 'JUPITER_VAULT_RATIO', policy: 'FLOFI_LIQUIDATION_MULTIPLE_2', applies: riskApplies, measuredBps: measured,
    liquidationBps: bps(v.config.liquidationThreshold), limitBps, passed: !riskApplies || measured !== null && measured <= limitBps };
  if (!risk.passed) fail('RISK_LIMIT_EXCEEDED', { measuredBps: measured, limitBps });
  const positionRef = { address: bound.address, nftId: bound.nftId, positionMint: bound.positionMint, exists: bound.exists };
  const before = vaultView(market, v, positionRef, amounts, price, slot, 'CHAIN_RECOMPUTED');
  const after = vaultView(market, v, { ...positionRef, exists: true }, afterAmounts, price, slot, 'SIMULATED');
  return finish(intent, workflow, { sim, now, blockhash: latest.blockhash, lastValidBlockHeight: latest.lastValidBlockHeight, slot, ownerLamports, watched, pre: accounts, setup,
    created, before, after, risk, moved, position: { kind: 'JUPITER_VAULT_POSITION', address: bound.address, id: String(bound.nftId), created: !bound.exists },
    finalInstructions: instructions(sim.units), tables, programs: [{ address: JL.vaults, version: '0.1.8', functionId: 'operate' }, { address: JL.oracle, version: '0.1.8',
      functionId: 'get-exchange-rate-operate' }], provider: { kind: 'JUPITER_LEND_API', endpoint: JL.api + JL.operateInstructions, observedAt },
    stateArtifact: { market: market.id, vaultState: hex(owned(accounts.get(keys[1]!), JL.vaults, 'VaultState')), oraclePrice: price.toString(),
      providerResponse: solanaSwapHash({ instructions: inspection.instructions.map(ix => ({ programId: ix.programId, data: toBase64(ix.data), accounts: ix.accounts })),
        lookupTable: inspection.lookupTable, nftId: inspection.nftId }), repayBuffer: repayBuffer.toString() },
    // Deposits and EXACT paybacks round up by one base unit or not, depending on the exchange price at landing (mainnet: 165696410 moved
    // 165696410; 8000000000 moved 8000000001). FloFi asked for amount − 1, so the owner spends at most the amount they authorized whichever way
    // landing rounds. A FULL repay: the ceiling (covering the maximum-rate accrual bound).
    ...op === 'supply' || op === 'repay' ? { maximumSpend: amount } : {} });
}

// ---------------------------------------------------------------------------------------------------------------- reads
export type JupiterLendMarketOptions = { readonly feePayer?: string; readonly provenance?: SolanaLendingMarketView['provenance'] };
/**
 * Every pinned Jupiter Lend market as the chain reports it (display, comparison and pickers; Simulate re-reads everything). Earn: Liquidity
 * supply APR with the rewards stream separately, never collateral, no LTV fields. Vault: supply APR on collateral and borrow APR on debt (with
 * magnifiers), CF/LT/LML/penalty, the debt token borrowable now from Liquidity and the vault's debt ceiling, the oracle operate price.
 * A market that cannot be read or verified is UNAVAILABLE with a closed reason note; nothing is estimated.
 */
export async function readJupiterLendMarkets(rpc: SolanaRpc, profile: SolanaLendingProfile = JUPITER_LEND_MAINNET, now = Date.now(),
  options: JupiterLendMarketOptions = {}): Promise<SolanaLendingMarketView[]> {
  if (profile.protocol !== 'jupiter-lend') fail('PROTOCOL_MISMATCH');
  await verifySolanaLendingCluster(rpc, profile.genesisHash, JUPITER_LEND_CODE);
  const nowSeconds = BigInt(Math.floor(now / 1000)), observedAt = new Date(now).toISOString(), provenance = options.provenance ?? 'PUBLIC_READ_ONLY';
  const keys = profile.markets.flatMap(m => m.product === 'JUPITER_EARN' ? earnKeys(m) : m.product === 'JUPITER_VAULT' ? vaultKeys(m) : []);
  const { slot, accounts } = await readAccounts(rpc, keys);
  let blockhash: string | null = null;
  const views: SolanaLendingMarketView[] = [];
  for (const market of profile.markets) {
    if (market.product === 'KAMINO_RESERVE') continue;
    const asset = market.product === 'JUPITER_EARN' ? market.asset : market.collateral, debt = market.product === 'JUPITER_VAULT' ? market.debt : null;
    const base = { protocol: profile.protocol, providerLabel: profile.providerLabel, product: market.product, marketId: market.id, market: market.address, label: market.label,
      asset: amountOf(asset, null), debt: debt ? amountOf(debt, null) : null, operations: [...market.operations], slot, observedAt, provenance } as const;
    try {
      if (market.product === 'JUPITER_EARN') {
        const e = earnState(market, slot, accounts, nowSeconds);
        views.push({ ...base, status: 'ACTIVE', supplyAprBps: jupiterLiquiditySupplyRateBps(e.reserve), borrowAprBps: null,
          rewardsAprBps: jupiterEarnRewardsAprBps(e.lending, e.rewards, e.fTokenSupply, nowSeconds), incentives: 'INCLUDED_SEPARATELY',
          utilizationBps: e.reserve.lastUtilization, totalSupply: jupiterEarnRedeemAssets(e.fTokenSupply, e.exchangePrice).toString(),
          totalBorrow: null, availableLiquidity: e.withdrawable.toString(), depositCapRemaining: null, borrowCapRemaining: null, maxLtvBps: null, liquidationThresholdBps: null,
          liquidationMaxLimitBps: null, borrowFactorPct: null, liquidationPenaltyBps: null, collateralEligible: false, price: null, priceQuote: null,
          notes: ['EARN_NOT_COLLATERAL'] });
        continue;
      }
      const v = vaultState(market, slot, accounts, nowSeconds), notes: string[] = ['MERKLE_REWARDS_NOT_INCLUDED'];
      const borrowPrices = jupiterLiquidityExchangePrices(v.borrowReserve, nowSeconds);
      const borrowable = jupiterVaultBorrowable(v.borrowPosition, v.borrowReserve, borrowPrices, v.borrowLiquidity, nowSeconds);
      const ceiling = jupiterBorrowLimit(v.borrowPosition, nowSeconds), borrowed = v.borrowPosition.amount;
      const ceilingRemaining = (ceiling > borrowed ? ceiling - borrowed : 0n) * (v.borrowPosition.withInterest ? borrowPrices.borrowExchangePrice : E12) / E12;
      let price: bigint | null = null;
      try {
        blockhash ??= (await latestBlockhash(rpc)).blockhash;
        price = await readJupiterLendOraclePrice(rpc, v.config.oracle, await vaultOracle(rpc, v), options.feePayer ?? JUPITER_LEND_READ_SIMULATION_PAYER, blockhash);
      } catch { notes.push('ORACLE_UNAVAILABLE'); }
      const sScale = scale9(market.collateral.decimals), dScale = scale9(market.debt.decimals);
      views.push({ ...base, status: 'ACTIVE', supplyAprBps: jupiterLiquiditySupplyRateBps(v.supplyReserve) + v.config.supplyRateMagnifier,
        borrowAprBps: v.borrowReserve.borrowRate + v.config.borrowRateMagnifier, rewardsAprBps: null, incentives: 'NOT_INCLUDED',
        utilizationBps: v.borrowReserve.lastUtilization, totalSupply: (v.state.totalSupply * v.prices.vaultSupplyExchangePrice / E12 / sScale).toString(),
        totalBorrow: (v.state.totalBorrow * v.prices.vaultBorrowExchangePrice / E12 / dScale).toString(), availableLiquidity: borrowable.toString(),
        depositCapRemaining: null, borrowCapRemaining: ceilingRemaining.toString(), maxLtvBps: bps(v.config.collateralFactor),
        liquidationThresholdBps: bps(v.config.liquidationThreshold), liquidationMaxLimitBps: bps(v.config.liquidationMaxLimit), borrowFactorPct: null,
        // Units differ inside VaultConfig: CF/LT/LML are per mille (800 = 80%, ×10 → bps) while liquidation_penalty is already in bps (1e4 = 100%):
        // the official docs list the USDe/PYUSD vault at "94% LTV, 95% Liquidation Threshold, 1% Liquidation Penalty" with raw 940 / 950 / 100,
        // and the official REST /borrow/vaults reports vault 1 (SOL/USDC) at liquidationPenalty "100" = 1%.
        liquidationPenaltyBps: v.config.liquidationPenalty, collateralEligible: true, price: price === null ? null : decimal(price, E15), priceQuote: price === null ? null : 'DEBT_TOKEN',
        notes });
    } catch (cause) {
      views.push({ ...base, status: 'UNAVAILABLE', supplyAprBps: null, borrowAprBps: null, rewardsAprBps: null, incentives: market.product === 'JUPITER_EARN' ? 'INCLUDED_SEPARATELY' : 'NOT_INCLUDED',
        utilizationBps: null, totalSupply: null, totalBorrow: null, availableLiquidity: null, depositCapRemaining: null, borrowCapRemaining: null, maxLtvBps: null,
        liquidationThresholdBps: null, liquidationMaxLimitBps: null, borrowFactorPct: null, liquidationPenaltyBps: null, collateralEligible: market.product === 'JUPITER_VAULT',
        price: null, priceQuote: null, notes: [closedCode(cause)] });
    }
  }
  return views;
}
const amountOf = (asset: SolanaLendingAsset, amount: bigint | null) => ({ mint: asset.mint, symbol: asset.symbol, decimals: asset.decimals, amount: (amount ?? 0n).toString() });
const closedCode = (cause: unknown) => { const message = cause instanceof Error ? cause.message : ''; return /^[A-Z][A-Z0-9_]{2,80}$/.test(message) ? message : `${JUPITER_LEND_CODE}_READ_FAILED`; };

/**
 * The owner's Jupiter Lend positions in pinned markets (Earn jlToken shares and pinned vault positions), including the read-only ones; what was
 * found but not shown is listed in the report's `skipped` (see `discoverJupiterLendPositionsReport`).
 */
export async function discoverJupiterLendPositions(rpc: SolanaRpc, profile: SolanaLendingProfile, ownerInput: string, now = Date.now()): Promise<(JupiterEarnPositionView | JupiterVaultPositionView)[]> {
  const report = await discoverJupiterLendPositionsReport(rpc, profile, ownerInput, now);
  // A list without the vault positions would read as "none": the plain form fails closed; the report keeps the Earn views with a closed note.
  if (report.vaultDiscovery.status !== 'COMPLETE') throw new Error(report.vaultDiscovery.reason);
  return report.positions;
}
export type JupiterLendDiscoveryReport = { readonly positions: (JupiterEarnPositionView | JupiterVaultPositionView)[];
  /** Shown positions FloFi cannot prepare an operation on (identity: the view objects of `positions`): Simulate would refuse them. */
  readonly readOnly: ReadonlySet<JupiterEarnPositionView | JupiterVaultPositionView>;
  /** Found but not shown, each with its closed reason and address (a vault Position PDA, or a jlToken account). Never silence. */
  readonly skipped: readonly { readonly position: string; readonly reason: string }[];
  readonly vaultDiscovery: { readonly status: 'COMPLETE' } | { readonly status: 'UNAVAILABLE'; readonly reason: string } };
/**
 * Like `discoverJupiterLendPositions`, with Earn independent of vault NFT discovery: when the vault positions cannot be discovered (for example
 * more candidate position NFTs than the lookup bound, or an RPC that refuses the owner-scoped lookup), the Earn views are still returned and
 * `vaultDiscovery` carries the closed reason.
 *
 * What FloFi can manage is exactly what Simulate accepts:
 *  - Earn: Simulate reads only the owner's canonical jlToken ATA. Shares there are one manageable view (that balance, never a sum with other
 *    accounts); shares in any other account are `skipped` (`JUPITER_LEND_SHARES_NOT_IN_OWNER_ATA`, one per account). Without shares in the ATA,
 *    the other accounts' total is one read-only view.
 *  - Vault: a position of a pinned vault, not liquidated, whose NFT sits in the owner's ATA is manageable; with its NFT in another account it is
 *    shown read-only. Positions of other vaults (`JUPITER_LEND_VAULT_NOT_SUPPORTED`), liquidated ones (`JUPITER_LEND_POSITION_LIQUIDATED`) and
 *    ones whose liquidation state could not be read (`JUPITER_LEND_LIQUIDATION_STATE_UNKNOWN`) are `skipped`: their amounts would be misleading.
 */
export async function discoverJupiterLendPositionsReport(rpc: SolanaRpc, profile: SolanaLendingProfile, ownerInput: string, now = Date.now()): Promise<JupiterLendDiscoveryReport> {
  if (profile.protocol !== 'jupiter-lend') fail('PROTOCOL_MISMATCH');
  const owner = solanaAddress(ownerInput), nowSeconds = BigInt(Math.floor(now / 1000)), X = JUPITER_LEND_CODE;
  await verifySolanaLendingCluster(rpc, profile.genesisHash, JUPITER_LEND_CODE);
  const rows = await ownerTokenAccounts(rpc, owner, { programId: S.token });
  const earnMarkets = profile.markets.filter((m): m is JupiterEarnMarket => m.product === 'JUPITER_EARN');
  const vaultMarkets = profile.markets.filter((m): m is JupiterVaultMarket => m.product === 'JUPITER_VAULT');
  const skipped: { position: string; reason: string }[] = [], readOnly = new Set<JupiterEarnPositionView | JupiterVaultPositionView>();
  let nfts: JupiterLendPositionNft[] = [], vaultDiscovery: JupiterLendDiscoveryReport['vaultDiscovery'] = { status: 'COMPLETE' };
  try {
    nfts = (await positionNfts(rpc, profile, owner, rows)).filter(p => {
      const reason = !p.pinned ? 'VAULT_NOT_SUPPORTED' : p.liquidated === null ? 'LIQUIDATION_STATE_UNKNOWN' : p.liquidated ? 'POSITION_LIQUIDATED' : null;
      if (reason) skipped.push({ position: p.position, reason: `${X}_${reason}` });
      return reason === null;
    });
  } catch (cause) { vaultDiscovery = { status: 'UNAVAILABLE', reason: closedCode(cause) }; }
  const keys = [...earnMarkets.flatMap(earnKeys), ...vaultMarkets.filter(m => nfts.some(p => p.vaultId === m.vaultId)).flatMap(vaultKeys)];
  const { slot, accounts } = await readAccounts(rpc, keys);
  const views: (JupiterEarnPositionView | JupiterVaultPositionView)[] = [];
  for (const market of earnMarkets) {
    const held = rows.filter(r => r.mint === market.fTokenMint && r.amount > 0n);
    if (!held.length) continue;
    const e = earnState(market, slot, accounts, nowSeconds), ata = jupiterEarnAccounts(market, owner).shareAccount, inAta = held.find(r => r.address === ata);
    if (inAta) {
      views.push(earnView(market, ata, inAta.amount, e.exchangePrice, slot, 'CHAIN_RECOMPUTED'));
      for (const r of held) if (r !== inAta) skipped.push({ position: r.address, reason: `${X}_SHARES_NOT_IN_OWNER_ATA` });
    } else {
      const view = earnView(market, held.length === 1 ? held[0]!.address : null, held.reduce((sum, r) => sum + r.amount, 0n), e.exchangePrice, slot, 'CHAIN_RECOMPUTED');
      views.push(view); readOnly.add(view);
    }
  }
  let blockhash: string | null = null;
  for (const market of vaultMarkets) {
    const held = nfts.filter(p => p.vaultId === market.vaultId);
    if (!held.length) continue;
    const v = vaultState(market, slot, accounts, nowSeconds);
    const price = await (async () => { blockhash ??= (await latestBlockhash(rpc)).blockhash;
      return readJupiterLendOraclePrice(rpc, v.config.oracle, await vaultOracle(rpc, v), owner, blockhash); })().catch(() => null);
    for (const p of held) {
      const view = vaultView(market, v, { address: p.position, nftId: p.nftId, positionMint: p.positionMint, exists: true },
        jupiterPositionAmounts(p.decoded, v.prices, market.collateral.decimals, market.debt.decimals), price, slot, 'CHAIN_RECOMPUTED');
      views.push(view);
      if (!p.manageable) readOnly.add(view);
    }
  }
  return { positions: views, readOnly, skipped, vaultDiscovery };
}

/** The reviewed position as the chain reports it after landing (at or after `minContextSlot`), recomputed with FloFi's formulas. */
export async function readJupiterLendPositionAfter(rpc: SolanaRpc, review: SolanaLendingReview, minContextSlot: number, now = Date.now()): Promise<JupiterEarnPositionView | JupiterVaultPositionView> {
  if (review.protocol !== 'jupiter-lend') fail('PROTOCOL_MISMATCH');
  const profile = JUPITER_LEND_MAINNET, market = profile.markets.find(m => m.address === review.market && m.id === review.marketId) ?? fail('MARKET_UNSUPPORTED');
  const nowSeconds = BigInt(Math.floor(now / 1000)), address = review.position.address ?? fail('POSITION_NOT_FOUND');
  if (market.product === 'JUPITER_EARN') {
    if (review.position.kind !== 'JUPITER_EARN_SHARES' || address !== jupiterEarnAccounts(market, review.owner).shareAccount) fail('POSITION_INVALID');
    const { slot, accounts } = await readAccounts(rpc, [address, ...earnKeys(market)], minContextSlot);
    const e = earnState(market, slot, accounts, nowSeconds), shares = tokenAmountOf(accounts.get(address) ?? null, review.owner, market.fTokenMint, 'ShareAccount');
    return earnView(market, shares === null ? null : address, shares ?? 0n, e.exchangePrice, slot, 'CHAIN_RECOMPUTED');
  }
  if (market.product !== 'JUPITER_VAULT' || review.position.kind !== 'JUPITER_VAULT_POSITION') return fail('POSITION_INVALID');
  const { slot, accounts } = await readAccounts(rpc, [address, ...vaultKeys(market)], minContextSlot);
  const v = vaultState(market, slot, accounts, nowSeconds), raw = accounts.get(address);
  if (!allocated(raw ?? undefined)) return vaultView(market, v, { address, nftId: Number(review.position.id), positionMint: null, exists: false }, { collateral: 0n, debt: 0n }, null, slot, 'CHAIN_RECOMPUTED');
  const p = decodeJupiterPosition(owned(raw, JL.vaults, 'Position'));
  if (p.vaultId !== market.vaultId || jupiterLendPda.position(p.vaultId, p.nftId) !== address) fail('POSITION_INVALID');
  const price = await (async () => readJupiterLendOraclePrice(rpc, v.config.oracle, await vaultOracle(rpc, v), review.owner, (await latestBlockhash(rpc)).blockhash))().catch(() => null);
  return vaultView(market, v, { address, nftId: p.nftId, positionMint: p.positionMint, exists: true }, jupiterPositionAmounts(p, v.prices, market.collateral.decimals, market.debt.decimals),
    price, slot, 'CHAIN_RECOMPUTED');
}
