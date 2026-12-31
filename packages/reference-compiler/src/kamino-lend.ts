// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the Kamino Lend (KLend) adapter, encoded by FloFi from the official IDL (v1.25.0 in the MIT npm tarball
 * @kamino-finance/klend-sdk 14.0.1, read as data only; no SDK dependency) and checked against live mainnet-beta accounts and transactions.
 *
 *   accounts      LendingMarket (4,664 B), Reserve (8,624 B), Obligation (3,344 B), UserMetadata (1,032 B): Anchor discriminator + exact size, zero-copy
 *                 little-endian fields at fixed offsets; `*Sf` = u128 fixed point / 2^60, `*Bsf` = 256-bit [u64;4] / 2^60.
 *   PDAs          ['user_meta', owner], [tag, id, owner, market, seed1, seed2] (vanilla: tag 0, default seeds), ['lma', market], Farms ['user', farm, obligation].
 *   instructions  init_user_metadata (no user lookup table), init_obligation (tag 0, id), init_obligation_farms_for_reserve, refresh_reserve,
 *                 refresh_obligation, and the V2 deposit / borrow / repay / withdraw (farms refreshed by the program's own CPI). A `None` optional
 *                 account is the KLend program id, read-only (Anchor convention).
 *
 * One owner-signed v0 transaction per operation: [CU limit, CU price, ATA CreateIdempotent | wSOL wrap, init_user_metadata?, init_obligation?,
 * init_obligation_farms_for_reserve?, refresh_reserve × other obligation reserves, refresh_reserve(action), refresh_obligation, <action>_v2,
 * CloseAccount(wSOL)?] with the market lookup table read from the chain. Rates and risk are recomputed from on-chain state with bigint math; FloFi
 * keeps its 2x liquidation margin (borrow-factor-adjusted debt <= 1/2 the liquidation limit) on top of the program's own limits. Obligations with an
 * elevation group, a referrer, a non-vanilla tag or a reserve that is not an Active Main Market reserve are refused (elevation-group obligations are
 * shown read-only by discovery). Nothing here signs or sends: simulation is read-only (`simulateTransaction`, sigVerify false) and the owner's wallet
 * signs the exact reviewed bytes.
 *
 * Reviewed amounts come from the owner's own accounts (token account or SOL delta) and the obligation's exact post-state, cross-checked against the
 * simulated reserve's exchange rate; the shared reserve totals other users move between the read and the simulation are never the measure. A FULL
 * repay passes the owner's ceiling (KLend settles min(amount, debt)), so the program can never take more than the reviewed maximum spend; the
 * contract's u64::MAX sentinel is used only for withdraw-all. `DEFAULT` binds the owner's single vanilla Main Market obligation (ids 0..3, plus any
 * other tag-0 obligation getProgramAccounts lists; fails closed without that list) and refuses several. A System-owned data-less account at a PDA FloFi
 * creates (pre-funded by anyone) is treated as not yet created: Anchor `init` and the ATA program keep its lamports and charge only the shortfall.
 */
import { KAMINO_LEND_MAINNET, KAMINO_LEND_PROGRAM, KAMINO_MAIN_MARKET, SOLANA_LENDING_SYSTEM, type KaminoReserveMarket, type SolanaLendingOperationId,
  type SolanaLendingProfile } from '@defi-workflow-engine/action-registry';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { associatedTokenAddress, base58Encode, decodeLookupTable, findProgramAddress, publicKeyBytes, readU16, readU64, sha256Hex, solanaAddress, toBase64, u64Bytes,
  type LookupTables, type SolanaAccountMeta, type SolanaInstruction } from './solana.js';
import { assertMessageRoundTrip, decodeRpcAccount, rpcContextValue, setComputeUnitLimit, setComputeUnitPrice, simulateSolanaMessage, solanaRecord,
  type RawSolanaAccount, type SolanaRpc } from './solana-swap.js';
import { buildSolanaLendingArtifacts, closeWrappedSolInstruction, compileSolanaLendingMessage, createAtaIdempotent, finishSolanaLendingReview, lendingTokenDelta,
  ownerTokenAccount, ratioBps, fixedToDecimal, solanaLendingIntent, verifySolanaLendingCluster, wrapSolInstructions, SOLANA_LENDING_PROGRAM_VERSION, type KaminoObligationView,
  type SolanaLendingMarketView, type SolanaLendingReview, type SolanaLendingRiskCheck, type SolanaLendingSetupAccount, type SolanaLendingTokenDelta } from './solana-lending.js';
import { unsignedTransactionBytes } from './kora.js';
import { kaminoRewardFarms, readKaminoObligationRewards } from './kamino-farms.js';

export const KAMINO_LEND_CODE = 'KAMINO_LEND';
const X = KAMINO_LEND_CODE;
const fail = (code: string, cause?: unknown): never => { throw new Error(`${X}_${code}`, cause === undefined ? undefined : { cause }); };
const K = KAMINO_LEND_PROGRAM, S = SOLANA_LENDING_SYSTEM, KLEND = K.klend;
/** The all-zero public key (`Pubkey::default()`): an empty slot, a missing farm, no referrer, a vanilla obligation seed. */
export const KAMINO_DEFAULT_PUBKEY = '11111111111111111111111111111111';
const NONE = KAMINO_DEFAULT_PUBKEY, ONE = 1n << 60n, U64_MAX = (1n << 64n) - 1n;
const utf8 = (text: string) => new TextEncoder().encode(text);
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');
const discriminator = (name: keyof typeof K.instructions) => [...Buffer.from(K.instructions[name], 'hex')];
const ceilDiv = (a: bigint, b: bigint) => b <= 0n ? fail('ARITHMETIC_INVALID') : (a + b - 1n) / b;

// ---------------------------------------------------------------------------------------------------------------- account decoders
const u8 = (d: Uint8Array, at: number) => { if (at < 0 || at >= d.length) throw new Error('SOLANA_DATA_TRUNCATED'); return d[at]!; };
const u32 = (d: Uint8Array, at: number) => { if (at < 0 || at + 4 > d.length) throw new Error('SOLANA_DATA_TRUNCATED'); return new DataView(d.buffer, d.byteOffset).getUint32(at, true); };
const u128 = (d: Uint8Array, at: number) => readU64(d, at) + (readU64(d, at + 8) << 64n);
const u256 = (d: Uint8Array, at: number) => readU64(d, at) + (readU64(d, at + 8) << 64n) + (readU64(d, at + 16) << 128n) + (readU64(d, at + 24) << 192n);
const pubkey = (d: Uint8Array, at: number) => { if (at < 0 || at + 32 > d.length) throw new Error('SOLANA_DATA_TRUNCATED'); return base58Encode(d.subarray(at, at + 32)); };
const text = (d: Uint8Array, at: number, length: number) => new TextDecoder().decode(d.subarray(at, at + length)).replace(/\0+$/, '');
function checkLayout(data: Uint8Array, layout: { readonly discriminator: string; readonly size: number }, code: string): void {
  if (!(data instanceof Uint8Array) || data.length !== layout.size || hex(data.subarray(0, 8)) !== layout.discriminator) fail(code);
}

/** One market elevation group (eMode): an obligation in it uses the group's LTV / liquidation threshold for every deposit and borrow factor 1. */
export type KaminoElevationGroup = { readonly id: number; readonly maxLiquidationBonusBps: number; readonly ltvPct: number; readonly liquidationThresholdPct: number;
  readonly allowNewLoans: boolean; readonly maxReservesAsCollateral: number; readonly debtReserve: string };
export type DecodedKaminoLendingMarket = { readonly version: bigint; readonly bumpSeed: number; readonly owner: string; readonly quoteCurrency: string;
  readonly referralFeeBps: number; readonly emergencyMode: boolean; readonly autodeleverageEnabled: boolean; readonly borrowDisabled: boolean;
  readonly liquidationMaxDebtCloseFactorPct: number; readonly insolvencyRiskUnhealthyLtvPct: number; readonly globalAllowedBorrowValue: bigint;
  readonly minNetValueInObligationSf: bigint; readonly name: string;
  /** Configured groups (id != 0), from the 32 slots at 200 (stride 72; on the Main Market slot k holds id k + 1). Display only: FloFi refuses eMode. */
  readonly elevationGroups: readonly KaminoElevationGroup[] };
/** LendingMarket (4,664 bytes, discriminator f6723262489d1c78): the flags and limits FloFi checks, and the elevation groups for read-only display. */
export function decodeKaminoLendingMarket(data: Uint8Array): DecodedKaminoLendingMarket {
  checkLayout(data, K.accounts.lendingMarket, 'MARKET_INVALID');
  const elevationGroups: KaminoElevationGroup[] = [];
  for (let k = 0; k < 32; k++) {
    const at = 200 + 72 * k, id = u8(data, at + 2);
    if (id !== 0) elevationGroups.push({ id, maxLiquidationBonusBps: readU16(data, at), ltvPct: u8(data, at + 3), liquidationThresholdPct: u8(data, at + 4), allowNewLoans: u8(data, at + 5) !== 0,
      maxReservesAsCollateral: u8(data, at + 6), debtReserve: pubkey(data, at + 8) });
  }
  return { version: readU64(data, 8), bumpSeed: Number(readU64(data, 16)), owner: pubkey(data, 24), quoteCurrency: text(data, 88, 32), referralFeeBps: readU16(data, 120),
    emergencyMode: u8(data, 122) !== 0, autodeleverageEnabled: u8(data, 123) !== 0, borrowDisabled: u8(data, 124) !== 0, liquidationMaxDebtCloseFactorPct: u8(data, 126),
    insolvencyRiskUnhealthyLtvPct: u8(data, 127), globalAllowedBorrowValue: readU64(data, 152), minNetValueInObligationSf: u128(data, 3224), name: text(data, 3248, 32),
    elevationGroups };
}

export type KaminoCurvePoint = { readonly utilizationRateBps: number; readonly borrowRateBps: number };
export type KaminoReserveConfig = { readonly status: number; readonly hostFixedInterestRateBps: number; readonly emergencyMode: boolean; readonly interestRateBasis: number;
  readonly protocolTakeRatePct: number; readonly loanToValuePct: number; readonly liquidationThresholdPct: number; readonly minLiquidationBonusBps: number;
  readonly maxLiquidationBonusBps: number; readonly originationFeeSf: bigint; readonly borrowRateCurve: readonly KaminoCurvePoint[]; readonly borrowFactorPct: bigint;
  /** Raw liquidity units. */ readonly depositLimit: bigint; readonly borrowLimit: bigint;
  readonly tokenInfo: { readonly name: string; readonly maxAgePriceSeconds: bigint; readonly scopePriceFeed: string; readonly switchboardPriceAggregator: string;
    readonly switchboardTwapAggregator: string; readonly pythPrice: string };
  readonly elevationGroups: readonly number[]; readonly disableUsageAsCollOutsideEmode: boolean; readonly utilizationLimitBlockBorrowingAbovePct: number;
  readonly borrowLimitOutsideElevationGroup: bigint; readonly debtMaturityTimestamp: bigint; readonly debtTermSeconds: bigint };
export type DecodedKaminoReserve = { readonly version: bigint; readonly lastUpdateSlot: bigint; readonly stale: boolean; readonly priceStatus: number;
  readonly lendingMarket: string; readonly farmCollateral: string; readonly farmDebt: string;
  readonly liquidity: { readonly mint: string; readonly supplyVault: string; readonly feeVault: string; readonly availableAmount: bigint; readonly borrowedAmountSf: bigint;
    /** USD x 2^60 per whole token, as of the last refresh_reserve. */ readonly marketPriceSf: bigint; readonly marketPriceLastUpdatedTs: bigint;
    readonly mintDecimals: number; readonly cumulativeBorrowRateBsf: bigint; readonly accumulatedProtocolFeesSf: bigint; readonly accumulatedReferrerFeesSf: bigint;
    readonly pendingReferrerFeesSf: bigint; readonly tokenProgram: string };
  readonly collateral: { readonly mint: string; readonly mintTotalSupply: bigint; readonly supplyVault: string };
  readonly config: KaminoReserveConfig; readonly borrowedAmountOutsideElevationGroup: bigint; readonly queuedCollateralAmount: bigint };
/** Reserve (8,624 bytes, discriminator 2bf2ccca1af73b7f): liquidity, collateral and config at the offsets verified against all 58 Main Market reserves. */
export function decodeKaminoReserve(data: Uint8Array): DecodedKaminoReserve {
  checkLayout(data, K.accounts.reserve, 'RESERVE_INVALID');
  const decimals = readU64(data, 272);
  if (decimals > 18n) fail('RESERVE_INVALID');
  const curve = Array.from({ length: 11 }, (_, i) => ({ utilizationRateBps: u32(data, 4920 + 8 * i), borrowRateBps: u32(data, 4924 + 8 * i) }));
  return { version: readU64(data, 8), lastUpdateSlot: readU64(data, 16), stale: u8(data, 24) !== 0, priceStatus: u8(data, 25), lendingMarket: pubkey(data, 32),
    farmCollateral: pubkey(data, 64), farmDebt: pubkey(data, 96),
    liquidity: { mint: pubkey(data, 128), supplyVault: pubkey(data, 160), feeVault: pubkey(data, 192), availableAmount: readU64(data, 224), borrowedAmountSf: u128(data, 232),
      marketPriceSf: u128(data, 248), marketPriceLastUpdatedTs: readU64(data, 264), mintDecimals: Number(decimals), cumulativeBorrowRateBsf: u256(data, 296),
      accumulatedProtocolFeesSf: u128(data, 344), accumulatedReferrerFeesSf: u128(data, 360), pendingReferrerFeesSf: u128(data, 376), tokenProgram: pubkey(data, 408) },
    collateral: { mint: pubkey(data, 2560), mintTotalSupply: readU64(data, 2592), supplyVault: pubkey(data, 2600) },
    config: { status: u8(data, 4856), hostFixedInterestRateBps: readU16(data, 4858), emergencyMode: u8(data, 4864) !== 0, interestRateBasis: u8(data, 4865),
      protocolTakeRatePct: u8(data, 4870), loanToValuePct: u8(data, 4872), liquidationThresholdPct: u8(data, 4873), minLiquidationBonusBps: readU16(data, 4874),
      maxLiquidationBonusBps: readU16(data, 4876), originationFeeSf: readU64(data, 4896), borrowRateCurve: curve, borrowFactorPct: readU64(data, 5008),
      depositLimit: readU64(data, 5016), borrowLimit: readU64(data, 5024),
      tokenInfo: { name: text(data, 5032, 32), maxAgePriceSeconds: readU64(data, 5096), scopePriceFeed: pubkey(data, 5112), switchboardPriceAggregator: pubkey(data, 5160),
        switchboardTwapAggregator: pubkey(data, 5192), pythPrice: pubkey(data, 5224) },
      elevationGroups: [...data.subarray(5480, 5500)].filter(group => group !== 0), disableUsageAsCollOutsideEmode: u8(data, 5500) !== 0,
      utilizationLimitBlockBorrowingAbovePct: u8(data, 5501), borrowLimitOutsideElevationGroup: readU64(data, 5504), debtMaturityTimestamp: readU64(data, 5776),
      debtTermSeconds: readU64(data, 5784) },
    borrowedAmountOutsideElevationGroup: readU64(data, 6704), queuedCollateralAmount: readU64(data, 6968) };
}

export type KaminoObligationDeposit = { readonly index: number; readonly reserve: string; /** cToken units. */ readonly depositedAmount: bigint; readonly marketValueSf: bigint };
export type KaminoObligationBorrow = { readonly index: number; readonly reserve: string; readonly cumulativeBorrowRateBsf: bigint; readonly borrowedAmountSf: bigint;
  readonly marketValueSf: bigint; readonly borrowFactorAdjustedMarketValueSf: bigint };
export type DecodedKaminoObligation = { readonly tag: bigint; readonly lastUpdateSlot: bigint; readonly stale: boolean; readonly lendingMarket: string; readonly owner: string;
  /** Active slots only (reserve != default), in array index order — the order refresh_obligation expects. */
  readonly deposits: readonly KaminoObligationDeposit[]; readonly borrows: readonly KaminoObligationBorrow[];
  /** Snapshots of the last refresh_obligation (display only; FloFi recomputes from reserve state). */
  readonly depositedValueSf: bigint; readonly borrowFactorAdjustedDebtValueSf: bigint; readonly allowedBorrowValueSf: bigint; readonly unhealthyBorrowValueSf: bigint;
  readonly elevationGroup: number; readonly hasDebt: boolean; readonly referrer: string; readonly borrowingDisabled: boolean;
  readonly numOfObsoleteDepositReserves: number; readonly numOfObsoleteBorrowReserves: number };
/** Obligation (3,344 bytes, discriminator a8ce8d6a584caca7): 8 deposit slots (stride 136 at 96) and 5 borrow slots (stride 200 at 1208). */
export function decodeKaminoObligation(data: Uint8Array): DecodedKaminoObligation {
  checkLayout(data, K.accounts.obligation, 'OBLIGATION_INVALID');
  const deposits: KaminoObligationDeposit[] = [], borrows: KaminoObligationBorrow[] = [];
  for (let i = 0; i < 8; i++) {
    const at = 96 + 136 * i, reserve = pubkey(data, at);
    if (reserve !== NONE) deposits.push({ index: i, reserve, depositedAmount: readU64(data, at + 32), marketValueSf: u128(data, at + 40) });
  }
  for (let i = 0; i < 5; i++) {
    const at = 1208 + 200 * i, reserve = pubkey(data, at);
    if (reserve !== NONE) borrows.push({ index: i, reserve, cumulativeBorrowRateBsf: u256(data, at + 32), borrowedAmountSf: u128(data, at + 88),
      marketValueSf: u128(data, at + 104), borrowFactorAdjustedMarketValueSf: u128(data, at + 120) });
  }
  return { tag: readU64(data, 8), lastUpdateSlot: readU64(data, 16), stale: u8(data, 24) !== 0, lendingMarket: pubkey(data, 32), owner: pubkey(data, 64), deposits, borrows,
    depositedValueSf: u128(data, 1192), borrowFactorAdjustedDebtValueSf: u128(data, 2208), allowedBorrowValueSf: u128(data, 2240), unhealthyBorrowValueSf: u128(data, 2256),
    elevationGroup: u8(data, 2285), numOfObsoleteDepositReserves: u8(data, 2286), hasDebt: u8(data, 2287) !== 0, referrer: pubkey(data, 2288),
    borrowingDisabled: u8(data, 2320) !== 0, numOfObsoleteBorrowReserves: u8(data, 2323) };
}
export type DecodedKaminoUserMetadata = { readonly referrer: string; readonly bump: bigint; readonly userLookupTable: string; readonly owner: string };
/** UserMetadata (1,032 bytes, discriminator 9dd6dceb6287ab1c). */
export function decodeKaminoUserMetadata(data: Uint8Array): DecodedKaminoUserMetadata {
  checkLayout(data, K.accounts.userMetadata, 'USER_METADATA_INVALID');
  return { referrer: pubkey(data, 8), bump: readU64(data, 40), userLookupTable: pubkey(data, 48), owner: pubkey(data, 80) };
}

// ---------------------------------------------------------------------------------------------------------------- PDAs
const ZERO = new Uint8Array(32);
export const kaminoUserMetadataAddress = (owner: string) => findProgramAddress([utf8('user_meta'), publicKeyBytes(owner)], KLEND);
/** A vanilla (tag 0) obligation: seeds [0, id, owner, market, default, default]. */
export function kaminoObligationAddress(owner: string, market: string = KAMINO_MAIN_MARKET.address, id = 0): string {
  if (!Number.isSafeInteger(id) || id < 0 || id > 255) fail('POSITION_INVALID');
  return findProgramAddress([Uint8Array.of(0), Uint8Array.of(id), publicKeyBytes(owner), publicKeyBytes(market), ZERO, ZERO], KLEND);
}
const authorities = new Map<string, string>();
/** ['lma', market]: owner of the supply vaults and mint authority of the cTokens. */
export function kaminoMarketAuthority(market: string): string {
  let authority = authorities.get(market);
  if (!authority) { authority = findProgramAddress([utf8('lma'), publicKeyBytes(market)], KLEND); authorities.set(market, authority); }
  return authority;
}
/** The obligation's farm user state under the Kamino Farms program: ['user', farm, obligation]. */
export const kaminoFarmUserStateAddress = (farm: string, obligation: string) => findProgramAddress([utf8('user'), publicKeyBytes(farm), publicKeyBytes(obligation)], K.farms);
/** The vanilla id of a tag-0 obligation address of (owner, market), or null when it is not one of ids 0..255. */
export function kaminoVanillaObligationId(owner: string, market: string, address: string): number | null {
  for (let id = 0; id < 256; id++) if (kaminoObligationAddress(owner, market, id) === address) return id;
  return null;
}

// ---------------------------------------------------------------------------------------------------------------- instructions
export type KaminoReserveRef = { readonly address: string; readonly reserve: DecodedKaminoReserve };
const ro = (pubkey: string): SolanaAccountMeta => ({ pubkey, isSigner: false, isWritable: false });
const rw = (pubkey: string): SolanaAccountMeta => ({ pubkey, isSigner: false, isWritable: true });
const signer = (pubkey: string, isWritable: boolean): SolanaAccountMeta => ({ pubkey, isSigner: true, isWritable });
/** An optional account set to None (Anchor): the program id, read-only. */
const none = () => ro(KLEND);
const amountBytes = (amount: bigint) => { if (typeof amount !== 'bigint' || amount <= 0n || amount > U64_MAX) fail('AMOUNT_INVALID'); return u64Bytes(amount); };
const instruction = (accounts: SolanaAccountMeta[], data: number[]): SolanaInstruction => ({ programId: KLEND, accounts, data: Uint8Array.from(data) });
/** V2 farm accounts: the obligation's farm user state and the reserve farm of that kind, or two None placeholders when the reserve has no such farm. */
function farmAccounts(reserve: DecodedKaminoReserve, obligation: string, kind: 'COLLATERAL' | 'DEBT'): SolanaAccountMeta[] {
  const farm = kind === 'COLLATERAL' ? reserve.farmCollateral : reserve.farmDebt;
  return farm === NONE ? [none(), none()] : [rw(kaminoFarmUserStateAddress(farm, obligation)), rw(farm)];
}
const userAccount = (owner: string, r: DecodedKaminoReserve, explicit?: string) =>
  explicit ?? associatedTokenAddress(owner, r.liquidity.mint, r.liquidity.tokenProgram, S.associatedToken);

/** init_user_metadata: one per wallet (program-wide). `userLookupTable` default = no user lookup table (FloFi never creates one). */
export function kaminoInitUserMetadataInstruction(owner: string, userLookupTable: string = NONE): SolanaInstruction {
  return instruction([signer(owner, false), signer(owner, true), rw(kaminoUserMetadataAddress(owner)), none(), ro(S.rent), ro(S.system)],
    [...discriminator('initUserMetadata'), ...publicKeyBytes(userLookupTable)]);
}
/** init_obligation { tag: 0, id }: a vanilla obligation of `owner` in `market` (requires the owner's user metadata). */
export function kaminoInitObligationInstruction(owner: string, market: string = KAMINO_MAIN_MARKET.address, id = 0): SolanaInstruction {
  return instruction([signer(owner, false), signer(owner, true), rw(kaminoObligationAddress(owner, market, id)), ro(market), ro(NONE), ro(NONE),
    ro(kaminoUserMetadataAddress(owner)), ro(S.rent), ro(S.system)], [...discriminator('initObligation'), 0, id]);
}
/** init_obligation_farms_for_reserve { mode }: 0 = collateral farm, 1 = debt farm. The obligation owner is named, not a signer; the payer signs. */
export function kaminoInitObligationFarmsForReserveInstruction(input: { readonly owner: string; readonly payer?: string; readonly obligation: string;
  readonly reserve: KaminoReserveRef; readonly mode: 0 | 1 }): SolanaInstruction {
  const r = input.reserve.reserve, farm = input.mode === 0 ? r.farmCollateral : r.farmDebt, market = r.lendingMarket;
  if (farm === NONE || (input.mode !== 0 && input.mode !== 1)) fail('FARM_STATE_INVALID');
  return instruction([signer(input.payer ?? input.owner, true), ro(input.owner), rw(input.obligation), ro(kaminoMarketAuthority(market)), rw(input.reserve.address), rw(farm),
    rw(kaminoFarmUserStateAddress(farm, input.obligation)), ro(market), ro(K.farms), ro(S.rent), ro(S.system)], [...discriminator('initObligationFarmsForReserve'), input.mode]);
}
/** refresh_reserve: oracle accounts from the reserve's own token info (pyth, switchboard price, switchboard TWAP, Scope prices); default = None. */
export function kaminoRefreshReserveInstruction(reserve: KaminoReserveRef): SolanaInstruction {
  const t = reserve.reserve.config.tokenInfo, oracle = (key: string) => key === NONE ? none() : ro(key);
  return instruction([rw(reserve.address), ro(reserve.reserve.lendingMarket), oracle(t.pythPrice), oracle(t.switchboardPriceAggregator), oracle(t.switchboardTwapAggregator),
    oracle(t.scopePriceFeed)], discriminator('refreshReserve'));
}
/**
 * refresh_obligation: remaining accounts are exactly the active deposit reserves in deposits[] order, then the active borrow reserves in borrows[]
 * order (writable). A brand-new (or empty) obligation has none. An obligation with a referrer needs referrer token states FloFi never builds: refused.
 */
export function kaminoRefreshObligationInstruction(market: string, obligation: string,
  state: Pick<DecodedKaminoObligation, 'deposits' | 'borrows' | 'referrer'> | null): SolanaInstruction {
  if (state && state.referrer !== NONE) fail('OBLIGATION_UNSUPPORTED');
  return instruction([ro(market), rw(obligation), ...(state?.deposits ?? []).map(d => rw(d.reserve)), ...(state?.borrows ?? []).map(b => rw(b.reserve))],
    discriminator('refreshObligation'));
}
export type KaminoActionInput = { readonly owner: string; readonly obligation: string; readonly reserve: KaminoReserveRef;
  /** Liquidity units (deposit, borrow, repay) or cToken units (withdraw); u64::MAX = full repay / withdraw all. */ readonly amount: bigint;
  /** The owner's liquidity token account; default its canonical ATA under the reserve's token program. */ readonly userTokenAccount?: string };
/** deposit_reserve_liquidity_and_obligation_collateral_v2 (17 accounts): liquidity in, cTokens minted and locked in the obligation. */
export function kaminoDepositV2Instruction(input: KaminoActionInput): SolanaInstruction {
  const r = input.reserve.reserve, market = r.lendingMarket;
  return instruction([signer(input.owner, true), rw(input.obligation), ro(market), ro(kaminoMarketAuthority(market)), rw(input.reserve.address), ro(r.liquidity.mint),
    rw(r.liquidity.supplyVault), rw(r.collateral.mint), rw(r.collateral.supplyVault), rw(userAccount(input.owner, r, input.userTokenAccount)), none(), ro(S.token),
    ro(r.liquidity.tokenProgram), ro(S.instructions), ...farmAccounts(r, input.obligation, 'COLLATERAL'), ro(K.farms)], [...discriminator('depositV2'), ...amountBytes(input.amount)]);
}
/** borrow_obligation_liquidity_v2 (15 accounts; no elevation group, so no remaining deposit reserves). */
export function kaminoBorrowV2Instruction(input: KaminoActionInput): SolanaInstruction {
  const r = input.reserve.reserve, market = r.lendingMarket;
  return instruction([signer(input.owner, false), rw(input.obligation), ro(market), ro(kaminoMarketAuthority(market)), rw(input.reserve.address), ro(r.liquidity.mint),
    rw(r.liquidity.supplyVault), rw(r.liquidity.feeVault), rw(userAccount(input.owner, r, input.userTokenAccount)), none(), ro(r.liquidity.tokenProgram), ro(S.instructions),
    ...farmAccounts(r, input.obligation, 'DEBT'), ro(K.farms)], [...discriminator('borrowV2'), ...amountBytes(input.amount)]);
}
/** repay_obligation_liquidity_v2 (13 accounts; the market authority sits after the farm accounts in V2). */
export function kaminoRepayV2Instruction(input: KaminoActionInput): SolanaInstruction {
  const r = input.reserve.reserve, market = r.lendingMarket;
  return instruction([signer(input.owner, false), rw(input.obligation), ro(market), rw(input.reserve.address), ro(r.liquidity.mint), rw(r.liquidity.supplyVault),
    rw(userAccount(input.owner, r, input.userTokenAccount)), ro(r.liquidity.tokenProgram), ro(S.instructions), ...farmAccounts(r, input.obligation, 'DEBT'),
    ro(kaminoMarketAuthority(market)), ro(K.farms)], [...discriminator('repayV2'), ...amountBytes(input.amount)]);
}
/** withdraw_obligation_collateral_and_redeem_reserve_collateral_v2 (17 accounts): `amount` in cToken units. */
export function kaminoWithdrawV2Instruction(input: KaminoActionInput): SolanaInstruction {
  const r = input.reserve.reserve, market = r.lendingMarket;
  return instruction([signer(input.owner, true), rw(input.obligation), ro(market), ro(kaminoMarketAuthority(market)), rw(input.reserve.address), ro(r.liquidity.mint),
    rw(r.collateral.supplyVault), rw(r.collateral.mint), rw(r.liquidity.supplyVault), rw(userAccount(input.owner, r, input.userTokenAccount)), none(), ro(S.token),
    ro(r.liquidity.tokenProgram), ro(S.instructions), ...farmAccounts(r, input.obligation, 'COLLATERAL'), ro(K.farms)], [...discriminator('withdrawV2'), ...amountBytes(input.amount)]);
}
const KLEND_NAMES: Readonly<Record<string, string>> = Object.freeze({ [K.instructions.initUserMetadata]: 'init_user_metadata', [K.instructions.initObligation]: 'init_obligation',
  [K.instructions.initObligationFarmsForReserve]: 'init_obligation_farms_for_reserve', [K.instructions.refreshReserve]: 'refresh_reserve',
  [K.instructions.refreshObligation]: 'refresh_obligation', [K.instructions.depositV2]: 'deposit_reserve_liquidity_and_obligation_collateral_v2',
  [K.instructions.borrowV2]: 'borrow_obligation_liquidity_v2', [K.instructions.repayV2]: 'repay_obligation_liquidity_v2',
  [K.instructions.withdrawV2]: 'withdraw_obligation_collateral_and_redeem_reserve_collateral_v2' });
/** The reviewed name of an instruction FloFi builds for a Kamino transaction; anything else is refused. */
export function kaminoInstructionName(ix: Pick<SolanaInstruction, 'programId' | 'data'>): string {
  const d = ix.data, op = d[0];
  if (ix.programId === S.computeBudget && (op === 2 && d.length === 5 || op === 3 && d.length === 9)) return op === 2 ? 'SetComputeUnitLimit' : 'SetComputeUnitPrice';
  if (ix.programId === S.associatedToken && d.length === 1 && op === 1) return 'CreateIdempotent';
  if (ix.programId === S.system && d.length === 12 && op === 2 && d[1] === 0 && d[2] === 0 && d[3] === 0) return 'Transfer';
  if (ix.programId === S.token && d.length === 1 && (op === 17 || op === 9)) return op === 17 ? 'SyncNative' : 'CloseAccount';
  if (ix.programId === KLEND && d.length >= 8) { const name = KLEND_NAMES[hex(d.subarray(0, 8))]; if (name) return name; }
  return fail('INSTRUCTION_UNKNOWN');
}

// ---------------------------------------------------------------------------------------------------------------- rates
/** reserveTotalSupply (liquidity x 2^60) = available + borrowed - protocol fees - referrer fees - pending referrer fees. */
export function kaminoReserveTotalSupplySf(r: DecodedKaminoReserve): bigint {
  const l = r.liquidity, total = (l.availableAmount << 60n) + l.borrowedAmountSf - l.accumulatedProtocolFeesSf - l.accumulatedReferrerFeesSf - l.pendingReferrerFeesSf;
  return total > 0n ? total : 0n;
}
/** Utilization = borrowed / total supply, as a fraction x 2^60 clamped to [0, 1]. */
export function kaminoUtilizationSf(r: DecodedKaminoReserve): bigint {
  const total = kaminoReserveTotalSupplySf(r);
  if (total === 0n) return 0n;
  const u = r.liquidity.borrowedAmountSf * ONE / total;
  return u > ONE ? ONE : u;
}
/**
 * The piecewise-linear borrow curve at utilization `u` (fraction x 2^60), in basis points x 2^60. The 11 points are read up to (and including) the
 * first point at 100% utilization; the curve must start at 0% and increase strictly in utilization, or it is refused.
 */
export function kaminoBorrowCurveRateBpsSf(curve: readonly KaminoCurvePoint[], u: bigint): bigint {
  const end = curve.findIndex(p => p.utilizationRateBps === 10_000), points = end < 0 ? [] : curve.slice(0, end + 1);
  if (points.length < 2 || points[0]!.utilizationRateBps !== 0 || points.some((p, i) => i > 0 && p.utilizationRateBps <= points[i - 1]!.utilizationRateBps)) fail('RATE_CURVE_INVALID');
  const at = (u < 0n ? 0n : u > ONE ? ONE : u) * 10_000n;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!, b = points[i]!, x0 = BigInt(a.utilizationRateBps) << 60n, x1 = BigInt(b.utilizationRateBps) << 60n;
    if (at <= x1) return (BigInt(a.borrowRateBps) << 60n) + (at - x0) * BigInt(b.borrowRateBps - a.borrowRateBps) / BigInt(b.utilizationRateBps - a.utilizationRateBps);
  }
  return BigInt(points[points.length - 1]!.borrowRateBps) << 60n;
}
export type KaminoReserveRates = { readonly utilizationBps: number; readonly borrowAprBps: number; readonly supplyAprBps: number;
  /** Exact APRs (before compounding) in basis points x 2^60. */ readonly borrowAprBpsSf: bigint; readonly supplyAprBpsSf: bigint };
/**
 * Base APRs from on-chain state: borrow = curve(U) + host fixed rate; supply = U x curve(U) x (1 - protocol take rate). Only the TrueApr interest basis
 * (1: accrual per second over a 365-day year) is supported; the Legacy per-slot basis realizes a slot-time-dependent multiple of the nominal curve and
 * returns null (`RATE_BASIS_UNSUPPORTED`). Incentives (Kamino farms) are never included.
 */
export function kaminoReserveRates(r: DecodedKaminoReserve): KaminoReserveRates | null {
  if (r.config.interestRateBasis !== 1) return null;
  const u = kaminoUtilizationSf(r), curve = kaminoBorrowCurveRateBpsSf(r.config.borrowRateCurve, u);
  const borrow = curve + (BigInt(r.config.hostFixedInterestRateBps) << 60n), take = BigInt(r.config.protocolTakeRatePct);
  if (take > 100n) fail('RESERVE_INVALID');
  const supply = u * curve / ONE * (100n - take) / 100n;
  return { utilizationBps: Number(u * 10_000n / ONE), borrowAprBps: Number(borrow >> 60n), supplyAprBps: Number(supply >> 60n), borrowAprBpsSf: borrow, supplyAprBpsSf: supply };
}
/** cToken units for an exact liquidity amount at the read exchange rate, rounded up (the withdraw argument for EXACT). */
export function kaminoCollateralForLiquidity(r: DecodedKaminoReserve, liquidity: bigint): bigint {
  const total = kaminoReserveTotalSupplySf(r);
  if (total === 0n || r.collateral.mintTotalSupply === 0n) fail('RESERVE_EMPTY');
  return ceilDiv(liquidity * r.collateral.mintTotalSupply << 60n, total);
}
/** Liquidity (x 2^60) that `collateral` cTokens redeem for at the read exchange rate. */
export function kaminoLiquidityForCollateralSf(r: DecodedKaminoReserve, collateral: bigint): bigint {
  return r.collateral.mintTotalSupply === 0n ? 0n : collateral * kaminoReserveTotalSupplySf(r) / r.collateral.mintTotalSupply;
}
/** Liquidity free to borrow or withdraw now: available minus the withdraw queue's queued cTokens at the exchange rate (the program's freely available). */
export function kaminoFreeLiquidity(r: DecodedKaminoReserve): bigint {
  const queued = kaminoLiquidityForCollateralSf(r, r.queuedCollateralAmount) >> 60n;
  return r.liquidity.availableAmount > queued ? r.liquidity.availableAmount - queued : 0n;
}
/** Debt including accrued interest (liquidity x 2^60): borrowedAmountSf x reserve cumulative rate / obligation cumulative rate. */
export function kaminoDebtSf(borrow: Pick<KaminoObligationBorrow, 'borrowedAmountSf' | 'cumulativeBorrowRateBsf'>, r: DecodedKaminoReserve): bigint {
  if (borrow.cumulativeBorrowRateBsf === 0n || r.liquidity.cumulativeBorrowRateBsf < borrow.cumulativeBorrowRateBsf) fail('OBLIGATION_INVALID');
  return borrow.borrowedAmountSf * r.liquidity.cumulativeBorrowRateBsf / borrow.cumulativeBorrowRateBsf;
}
/** USD x 2^60 of a liquidity amount (x 2^60) at the reserve's protocol oracle price. */
const usdSf = (amountSf: bigint, r: DecodedKaminoReserve) => amountSf * r.liquidity.marketPriceSf / (10n ** BigInt(r.liquidity.mintDecimals) << 60n);
/** Six-decimal USD: limits and collateral round down, debt rounds up (FloFi's comparisons are then conservative). */
function usd(valueSf: bigint, up: boolean): string {
  const micro = up ? ceilDiv(valueSf * 1_000_000n, ONE) : valueSf * 1_000_000n >> 60n;
  return `${micro / 1_000_000n}.${(micro % 1_000_000n).toString().padStart(6, '0')}`;
}
const microUsd = (value: string): bigint => {
  const m = /^([0-9]{1,30})\.([0-9]{6})$/.exec(value);
  return m ? BigInt(m[1]!) * 1_000_000n + BigInt(m[2]!) : fail('POSITION_VIEW_INVALID');
};

// ---------------------------------------------------------------------------------------------------------------- positions and risk
export type KaminoReserves = ReadonlyMap<string, DecodedKaminoReserve>;
const symbolOf = (reserve: string) => KAMINO_LEND_MAINNET.markets.find((m): m is KaminoReserveMarket => m.address === reserve && m.product === 'KAMINO_RESERVE')?.asset.symbol ?? null;
/** The market's elevation group `id`, or null when it is not configured exactly once with non-zero LTV and liquidation threshold. */
export function kaminoElevationGroup(market: Pick<DecodedKaminoLendingMarket, 'elevationGroups'>, id: number): KaminoElevationGroup | null {
  const groups = market.elevationGroups.filter(g => g.id === id);
  return id !== 0 && groups.length === 1 && groups[0]!.ltvPct > 0 && groups[0]!.liquidationThresholdPct > 0 ? groups[0]! : null;
}
type ObligationMath = { depositedSf: bigint; debtSf: bigint; adjustedDebtSf: bigint; borrowLimitSf: bigint; liquidationLimitSf: bigint;
  deposits: { reserve: string; r: DecodedKaminoReserve; collateral: bigint; liquiditySf: bigint; valueSf: bigint }[];
  borrows: { reserve: string; r: DecodedKaminoReserve; debtSf: bigint; valueSf: bigint }[] };
/**
 * Recomputed from reserve state (never the obligation's stale value snapshots). An elevation-group obligation needs the market's groups (display only):
 * like refresh_obligation, every deposit then uses the group's LTV / liquidation threshold and every borrow factor is 1. Without them it is refused.
 */
function obligationMath(obligation: DecodedKaminoObligation | null, reserves: KaminoReserves, market?: Pick<DecodedKaminoLendingMarket, 'elevationGroups'>): ObligationMath {
  const math: ObligationMath = { depositedSf: 0n, debtSf: 0n, adjustedDebtSf: 0n, borrowLimitSf: 0n, liquidationLimitSf: 0n, deposits: [], borrows: [] };
  if (!obligation) return math;
  const group = obligation.elevationGroup === 0 ? null : (market && kaminoElevationGroup(market, obligation.elevationGroup)) ?? fail('OBLIGATION_UNSUPPORTED');
  const reserveOf = (address: string) => { const r = reserves.get(address) ?? fail('RESERVE_UNREADABLE'); if (r.lendingMarket !== obligation.lendingMarket) fail('RESERVE_MISMATCH'); return r; };
  for (const d of obligation.deposits) {
    const r = reserveOf(d.reserve), liquiditySf = kaminoLiquidityForCollateralSf(r, d.depositedAmount), valueSf = usdSf(liquiditySf, r);
    const collateral = group !== null || !r.config.disableUsageAsCollOutsideEmode;
    const ltv = BigInt(group ? group.ltvPct : r.config.loanToValuePct), liquidation = BigInt(group ? group.liquidationThresholdPct : r.config.liquidationThresholdPct);
    math.depositedSf += valueSf;
    math.borrowLimitSf += collateral ? valueSf * ltv / 100n : 0n;
    math.liquidationLimitSf += collateral ? valueSf * liquidation / 100n : 0n;
    math.deposits.push({ reserve: d.reserve, r, collateral: d.depositedAmount, liquiditySf, valueSf });
  }
  for (const b of obligation.borrows) {
    const r = reserveOf(b.reserve), debtSf = kaminoDebtSf(b, r), valueSf = usdSf(debtSf, r);
    const factor = group === null && r.config.borrowFactorPct > 100n ? r.config.borrowFactorPct : 100n;
    math.debtSf += valueSf; math.adjustedDebtSf += ceilDiv(valueSf * factor, 100n);
    math.borrows.push({ reserve: b.reserve, r, debtSf, valueSf });
  }
  return math;
}
/**
 * The obligation as FloFi shows and checks it: deposits (liquidity from the cToken exchange rate), debt with interest (cumulative-rate ratio), USD at the
 * protocol oracle price of the given reserve states, borrow-factor-adjusted debt, borrow limit (sum of deposit x LTV) and liquidation limit (sum of deposit
 * x liquidation threshold). The market-wide `globalAllowedBorrowValue` cap is not applied to the borrow limit (display; the program enforces it). Every
 * referenced reserve must be given; `null` is an obligation that does not exist (yet). An elevation-group obligation is recomputed only when `market`
 * (its elevation groups) is given — read-only display; FloFi never operates on it.
 */
export function kaminoObligationView(obligationAddress: string, obligation: DecodedKaminoObligation | null, reservesByAddress: KaminoReserves, slot: number,
  source: KaminoObligationView['source'], market?: Pick<DecodedKaminoLendingMarket, 'elevationGroups'>): KaminoObligationView {
  const m = obligationMath(obligation, reservesByAddress, market);
  const token = (reserve: string, r: DecodedKaminoReserve) => ({ reserve, mint: r.liquidity.mint, symbol: symbolOf(reserve), decimals: r.liquidity.mintDecimals });
  return { model: 'KAMINO_OBLIGATION', obligation: obligationAddress, exists: obligation !== null, lendingMarket: obligation?.lendingMarket ?? KAMINO_MAIN_MARKET.address,
    tag: Number(obligation?.tag ?? 0n), elevationGroup: obligation?.elevationGroup ?? 0,
    deposits: m.deposits.map(d => ({ ...token(d.reserve, d.r), amount: (d.liquiditySf >> 60n).toString(), collateralAmount: d.collateral.toString(), valueUsd: usd(d.valueSf, false) })),
    borrows: m.borrows.map(b => ({ ...token(b.reserve, b.r), amount: ceilDiv(b.debtSf, ONE).toString(), valueUsd: usd(b.valueSf, true) })),
    depositedValueUsd: usd(m.depositedSf, false), debtValueUsd: usd(m.debtSf, true), adjustedDebtValueUsd: usd(m.adjustedDebtSf, true),
    borrowLimitUsd: usd(m.borrowLimitSf, false), liquidationLimitUsd: usd(m.liquidationLimitSf, false), ltvBps: ratioBps(m.adjustedDebtSf, m.depositedSf),
    maxLtvBps: ratioBps(m.borrowLimitSf, m.depositedSf), liquidationLtvBps: ratioBps(m.liquidationLimitSf, m.depositedSf), slot, source };
}
/**
 * FloFi's 2x liquidation margin in Kamino terms. It applies after a borrow, and after a withdraw that leaves debt: passed iff 2 x borrow-factor-adjusted
 * debt <= liquidation limit (unhealthyBorrowValue). measured = LTV (adjusted debt / deposits), liquidation = liquidation LTV, limit = liquidation / 2.
 */
export function kaminoRiskCheck(operation: SolanaLendingOperationId, after: KaminoObligationView, profile: SolanaLendingProfile = KAMINO_LEND_MAINNET): SolanaLendingRiskCheck {
  const debt = microUsd(after.adjustedDebtValueUsd), limit = microUsd(after.liquidationLimitUsd), multiple = profile.minimumLiquidationMultiple;
  const applies = operation === 'borrow' || operation === 'withdraw' && (after.borrows.length > 0 || debt > 0n);
  const liquidationBps = after.liquidationLtvBps;
  return { model: 'KAMINO_LTV', policy: 'FLOFI_LIQUIDATION_MULTIPLE_2', applies, measuredBps: after.ltvBps, liquidationBps,
    limitBps: liquidationBps === null ? null : Math.floor(liquidationBps / multiple), passed: !applies || BigInt(multiple) * debt <= limit };
}
const isMainMarketActive = (r: DecodedKaminoReserve) => r.lendingMarket === KAMINO_MAIN_MARKET.address && r.config.status === 0 && !r.config.emergencyMode &&
  r.config.debtTermSeconds === 0n;
/**
 * Whether FloFi can manage an obligation: vanilla tag 0, no elevation group, no referrer, Main Market, and every deposit and borrow in an Active Main
 * Market reserve. A decoded obligation is checked fully (with `reserves`, else only pinned reserves count); a view carries no referrer, so it is checked
 * structurally against the pinned reserves, and Simulate re-checks everything from the chain.
 */
export function kaminoObligationManageable(input: DecodedKaminoObligation | KaminoObligationView, reserves?: KaminoReserves): boolean {
  const pinned = (reserve: string) => KAMINO_LEND_MAINNET.markets.some(m => m.address === reserve);
  const ok = (reserve: string) => { const r = reserves?.get(reserve); return r ? isMainMarketActive(r) : pinned(reserve); };
  if ('model' in input) return input.model === 'KAMINO_OBLIGATION' && input.tag === 0 && input.elevationGroup === 0 && input.lendingMarket === KAMINO_MAIN_MARKET.address &&
    [...input.deposits, ...input.borrows].every(entry => ok(entry.reserve));
  return input.tag === 0n && input.elevationGroup === 0 && input.referrer === NONE && input.lendingMarket === KAMINO_MAIN_MARKET.address &&
    [...input.deposits, ...input.borrows].every(entry => ok(entry.reserve));
}

// ---------------------------------------------------------------------------------------------------------------- chain reads
type Read = { slot: number; accounts: RawSolanaAccount[] };
/** `getMultipleAccounts` takes at most 100 keys per request (the RPC refuses more). */
const ACCOUNTS_PER_REQUEST = 100;
/**
 * The accounts of `keys`, in order. Up to 100 keys are one request at one slot (every read FloFi makes of the Main Market and an obligation's
 * reserves fits); a longer list (discovery of many obligations) is read in batches of 100, each at or after the first batch's slot, and `slot` is
 * the newest batch's slot.
 */
async function readAccounts(rpc: SolanaRpc, keys: readonly string[], minContextSlot?: number): Promise<Read> {
  let slot = -1, floor = minContextSlot;
  const accounts: RawSolanaAccount[] = [];
  for (let i = 0; i < keys.length || i === 0; i += ACCOUNTS_PER_REQUEST) {
    const batch = keys.slice(i, i + ACCOUNTS_PER_REQUEST);
    const config = { encoding: 'base64', commitment: 'confirmed', ...floor === undefined ? {} : { minContextSlot: floor } };
    let result: Record<string, unknown>;
    try { result = solanaRecord(await rpc('getMultipleAccounts', [batch, config]), 'SOLANA_RPC_INVALID'); } catch (cause) { return fail('RPC_UNAVAILABLE', cause); }
    const context = result.context && typeof result.context === 'object' ? result.context as Record<string, unknown> : {};
    if (!Array.isArray(result.value) || result.value.length !== batch.length || !Number.isSafeInteger(context.slot)) fail('RPC_INVALID');
    try { accounts.push(...(result.value as unknown[]).map(decodeRpcAccount)); } catch (cause) { return fail('RPC_INVALID', cause); }
    if (floor !== undefined && (context.slot as number) < floor) fail('RPC_INVALID');
    slot = Math.max(slot, context.slot as number); floor = Math.max(floor ?? 0, context.slot as number);
  }
  return { slot, accounts };
}
/**
 * A System-owned, data-less account where FloFi expects a program account: anyone can send rent-exempt lamports to a derivable address. It is not yet
 * created; Anchor `init` (and the ATA program) keep its lamports, charge the payer only the shortfall, then allocate and assign it.
 */
const unallocated = (account: RawSolanaAccount | undefined): boolean => !!account && account.owner === S.system && account.data.length === 0;
const allocated = (account: RawSolanaAccount | undefined): account is NonNullable<RawSolanaAccount> => !!account && !unallocated(account);
const prefundedLamports = (account: RawSolanaAccount | undefined): bigint => account && unallocated(account) ? account.lamports : 0n;
/**
 * A post-state with no account: `simulateTransaction` reports an account the transaction closed (the temporary wSOL account) as a lamport-free,
 * data-less System account, never as null (mainnet-beta, verified 2026-11-29 on a Main Market SOL deposit). Anything else is still an account.
 */
const closedOrAbsent = (account: RawSolanaAccount | undefined): boolean => !account || account.lamports === 0n && account.data.length === 0 && account.owner === S.system;
const kaminoData = (account: RawSolanaAccount | undefined, code: string): Uint8Array => !account || account.owner !== KLEND ? fail(code) : account.data;
function decodeReserveAccount(account: RawSolanaAccount | undefined, code = 'RESERVE_UNREADABLE'): DecodedKaminoReserve {
  const data = kaminoData(account, code);
  try { return decodeKaminoReserve(data); } catch { return fail(code); }
}
/** The pinned registry identity of a Main Market reserve: market, mint/decimals, classic SPL token program, vaults and collateral, exactly. */
export function assertKaminoReservePins(market: KaminoReserveMarket, r: DecodedKaminoReserve): void {
  if (r.lendingMarket !== market.lendingMarket || r.liquidity.mint !== market.asset.mint || r.liquidity.mintDecimals !== market.asset.decimals ||
      r.liquidity.tokenProgram !== S.token || market.asset.program !== 'spl-token' || r.liquidity.supplyVault !== market.vaults.liquiditySupply ||
      r.liquidity.feeVault !== market.vaults.fee || r.collateral.mint !== market.vaults.collateralMint || r.collateral.supplyVault !== market.vaults.collateralSupply) fail('RESERVE_MISMATCH');
}
const kaminoProfile = (profile: SolanaLendingProfile) => profile.protocol === 'kamino-lend' ? profile : fail('PROTOCOL_MISMATCH');

/**
 * The pinned Main Market reserves as read at one slot (display, comparison and pickers; Simulate re-reads everything). A reserve that is unreadable,
 * differs from its pins or is not Active is UNAVAILABLE with null figures, never estimated.
 */
export async function readKaminoMarkets(rpc: SolanaRpc, profile: SolanaLendingProfile = KAMINO_LEND_MAINNET, now = Date.now(),
  options: { readonly provenance?: 'PUBLIC_READ_ONLY' | 'MOCKED' } = {}): Promise<SolanaLendingMarketView[]> {
  kaminoProfile(profile);
  await verifySolanaLendingCluster(rpc, profile.genesisHash, X);
  const pins = profile.markets.filter((m): m is KaminoReserveMarket => m.product === 'KAMINO_RESERVE');
  const read = await readAccounts(rpc, [KAMINO_MAIN_MARKET.address, ...pins.map(m => m.reserve)]);
  let market: DecodedKaminoLendingMarket;
  try { market = decodeKaminoLendingMarket(kaminoData(read.accounts[0], 'MARKET_INVALID')); } catch { return fail('MARKET_INVALID'); }
  const observedAt = new Date(now).toISOString(), provenance = options.provenance ?? 'PUBLIC_READ_ONLY';
  return pins.map((pin, i): SolanaLendingMarketView => {
    const notes: string[] = [];
    const r = ((): DecodedKaminoReserve | null => {
      try { const decoded = decodeReserveAccount(read.accounts[i + 1]); assertKaminoReservePins(pin, decoded); return decoded; } catch (error) {
        notes.push((error as Error).message === `${X}_RESERVE_MISMATCH` ? 'RESERVE_MISMATCH' : 'RESERVE_UNREADABLE'); return null;
      }
    })();
    if (r && !isMainMarketActive(r)) { notes.push('RESERVE_NOT_ACTIVE'); }
    if (market.emergencyMode) notes.push('MARKET_EMERGENCY_MODE');
    const active = r !== null && notes.length === 0;
    const asset = { mint: pin.asset.mint, symbol: pin.asset.symbol, decimals: pin.asset.decimals };
    const base = { protocol: profile.protocol, providerLabel: profile.providerLabel, product: pin.product, marketId: pin.id, market: pin.address, label: pin.label,
      debt: null, slot: read.slot, observedAt, provenance, rewardsAprBps: null } as const;
    if (!active || !r) return { ...base, status: 'UNAVAILABLE', asset: { ...asset, amount: '0' }, operations: [], supplyAprBps: null, borrowAprBps: null, incentives: 'NOT_INCLUDED',
      utilizationBps: null, totalSupply: null, totalBorrow: null, availableLiquidity: null, depositCapRemaining: null, borrowCapRemaining: null, maxLtvBps: null,
      liquidationThresholdBps: null, liquidationMaxLimitBps: null, borrowFactorPct: null, liquidationPenaltyBps: null, collateralEligible: false, price: null, priceQuote: null, notes };
    let rates: KaminoReserveRates | null = null;
    try { rates = kaminoReserveRates(r); if (!rates) notes.push('RATE_BASIS_UNSUPPORTED'); } catch { notes.push('RATE_CURVE_INVALID'); }
    const farmed = r.farmCollateral !== NONE || r.farmDebt !== NONE;
    if (farmed) notes.push('INCENTIVES_NOT_INCLUDED');
    if (BigInt(Math.floor(now / 1000)) > r.liquidity.marketPriceLastUpdatedTs + r.config.tokenInfo.maxAgePriceSeconds) notes.push('PRICE_AS_OF_LAST_REFRESH');
    const total = kaminoReserveTotalSupplySf(r) >> 60n, borrowed = r.liquidity.borrowedAmountSf >> 60n, c = r.config;
    const remaining = (limit: bigint, used: bigint) => limit === U64_MAX ? null : (limit > used ? limit - used : 0n);
    const reserveCap = remaining(c.borrowLimit, borrowed), outsideCap = remaining(c.borrowLimitOutsideElevationGroup, r.borrowedAmountOutsideElevationGroup);
    const borrowCap = reserveCap === null ? outsideCap : outsideCap === null ? reserveCap : reserveCap < outsideCap ? reserveCap : outsideCap;
    // Borrow is offered only where Simulate would accept one: a market-wide borrow switch, an origination fee FloFi does not model and the reserve's
    // utilization block (no amount can be borrowed once utilization is at or above it) refuse it there, so they remove it here, with a closed note.
    const borrowFee = c.originationFeeSf !== 0n, utilizationCap = BigInt(c.utilizationLimitBlockBorrowingAbovePct);
    const utilizationBlocked = utilizationCap > 0n && (r.liquidity.borrowedAmountSf + ONE) * 100n > utilizationCap * kaminoReserveTotalSupplySf(r);
    const operations = pin.operations.filter(op => op !== 'borrow' || !market.borrowDisabled && c.borrowLimit > 0n && !borrowFee && !utilizationBlocked);
    if (market.borrowDisabled) notes.push('MARKET_BORROW_DISABLED');
    if (borrowFee) notes.push('BORROW_FEE_UNSUPPORTED');
    if (utilizationBlocked) notes.push('UTILIZATION_BORROW_BLOCKED');
    if (r.queuedCollateralAmount > 0n) notes.push('WITHDRAW_QUEUE_PENDING');
    const collateralEligible = c.loanToValuePct > 0 && !c.disableUsageAsCollOutsideEmode;
    return { ...base, status: 'ACTIVE', asset: { ...asset, amount: total.toString() }, operations, supplyAprBps: rates?.supplyAprBps ?? null, borrowAprBps: rates?.borrowAprBps ?? null,
      incentives: farmed ? 'NOT_INCLUDED' : 'NONE', utilizationBps: rates?.utilizationBps ?? ratioBps(r.liquidity.borrowedAmountSf, kaminoReserveTotalSupplySf(r)),
      totalSupply: total.toString(), totalBorrow: borrowed.toString(), availableLiquidity: kaminoFreeLiquidity(r).toString(),
      depositCapRemaining: remaining(c.depositLimit, total)?.toString() ?? null, borrowCapRemaining: borrowCap?.toString() ?? null,
      maxLtvBps: c.loanToValuePct * 100, liquidationThresholdBps: c.liquidationThresholdPct * 100, liquidationMaxLimitBps: null, borrowFactorPct: Number(c.borrowFactorPct),
      liquidationPenaltyBps: c.maxLiquidationBonusBps, collateralEligible, price: fixedToDecimal(r.liquidity.marketPriceSf, 60n, 6), priceQuote: 'USD', notes };
  });
}

/** Vanilla obligation ids FloFi derives without getProgramAccounts (DEFAULT resolution and the discovery fallback): 0..3. */
export const KAMINO_VANILLA_IDS = 4;
type ListedObligation = { address: string; obligation: DecodedKaminoObligation };
const ownedObligation = (owner: string, market: string, address: string, account: RawSolanaAccount | undefined): ListedObligation => {
  const obligation = decodeKaminoObligation(kaminoData(account, 'RPC_INVALID'));
  if (obligation.owner !== owner || obligation.lendingMarket !== market) fail('RPC_INVALID');
  return { address, obligation };
};
/**
 * Every obligation of `owner` in `market` by getProgramAccounts (dataSize 3,344, market at 32, owner at 64), or null when the call itself fails for any
 * reason (a transport that denies the method, an RPC that refuses or times out). A malformed or foreign answer is refused, never ignored. Simulate's
 * DEFAULT binding fails closed on null (`POSITION_DISCOVERY_UNAVAILABLE`); only discovery falls back to the vanilla ids.
 */
async function listKaminoObligations(rpc: SolanaRpc, owner: string, market: string): Promise<ListedObligation[] | null> {
  const listed: unknown = await Promise.resolve().then(() => rpc('getProgramAccounts', [KLEND, { encoding: 'base64', commitment: 'confirmed', filters: [{ dataSize: K.accounts.obligation.size },
    { memcmp: { offset: 32, bytes: market } }, { memcmp: { offset: 64, bytes: owner } }] }])).catch(() => null);
  if (listed === null) return null;
  if (!Array.isArray(listed) || listed.length > 512) fail('RPC_INVALID');
  return (listed as unknown[]).map(item => {
    const entry = solanaRecord(item, `${X}_RPC_INVALID`);
    let account: RawSolanaAccount, address: string;
    try { address = solanaAddress(entry.pubkey); account = decodeRpcAccount(entry.account); } catch { return fail('RPC_INVALID'); }
    try { return ownedObligation(owner, market, address, account); } catch { return fail('RPC_INVALID'); }
  });
}

/**
 * The ordinary obligations of a wallet in the Main Market as a transaction that names none would meet them (`simulateKaminoLending`), the empty ones too. `usable`: that simulation would accept acting on it (the operation's own limits aside), judged as it judges:
 * from the decoded obligation, the reserves it uses and the wallet's own metadata. `complete`: every one of them is listed. `opens`: a wallet without one could open its first (not when it was referred to Kamino).
 */
export type KaminoDepositAccounts = { readonly accounts: readonly { readonly obligation: string; readonly usable: boolean }[]; readonly complete: boolean; readonly opens: boolean };
/** How long the one read a wallet without obligations costs may take: a scan that found nothing is not held up by it. */
const DEPOSITS_BUDGET_MS = 2_000;
export type KaminoDiscoveryOptions = {
  /** Receives the wallet's ordinary obligations, for a check before money moves toward one. Asked only by who needs it: a wallet with no obligation costs one more read. */ readonly deposits?: (value: KaminoDepositAccounts) => void;
  /** Vanilla obligation ids derived when getProgramAccounts is unavailable (default 4: ids 0..3). */ readonly vanillaIds?: number;
  /**
   * Receives every obligation that was found but not shown, with its closed reason code, and `{ obligation: '*', reason: 'DISCOVERY_VANILLA_IDS_ONLY' }`
   * when getProgramAccounts was unavailable: the result then covers only the vanilla ids and may miss Multiply/Leverage or higher-id obligations.
   */
  readonly skipped?: { obligation: string; reason: string }[];
  /** How long the obligations' rewards may take (default 3 s). They also stop at `rewardsBy` from the start of the read, so waiting for them never costs the positions their own time. */
  readonly rewardsBudgetMs?: number; readonly rewardsBy?: number };
/**
 * Every Main Market obligation of `owner`: getProgramAccounts when the RPC serves it, else the vanilla PDAs ids 0..3 (reported as partial coverage). The
 * obligations, the market and every reserve they reference are then read together at one slot and recomputed (CHAIN_RECOMPUTED). Elevation-group
 * obligations are recomputed with their group's parameters for read-only display (`elevationGroup` != 0; never manageable). An obligation naming a
 * reserve that is unreadable or of another market, or an unknown group, is skipped with a reason. Use `kaminoObligationManageable` to mark which ones
 * FloFi can manage.
 */
export async function discoverKaminoPositions(rpc: SolanaRpc, profile: SolanaLendingProfile, ownerInput: string, options: KaminoDiscoveryOptions = {}): Promise<KaminoObligationView[]> {
  kaminoProfile(profile);
  const started = Date.now();
  let owner: string;
  try { owner = solanaAddress(ownerInput); } catch { return fail('OWNER_INVALID'); }
  await verifySolanaLendingCluster(rpc, profile.genesisHash, X);
  const market = KAMINO_MAIN_MARKET.address, skip = (obligation: string, reason: string) => { options.skipped?.push({ obligation, reason }); };
  let found = await listKaminoObligations(rpc, owner, market);
  if (found === null) {
    skip('*', 'DISCOVERY_VANILLA_IDS_ONLY');
    const ids = Math.min(256, Math.max(1, options.vanillaIds ?? KAMINO_VANILLA_IDS)), addresses = Array.from({ length: ids }, (_, id) => kaminoObligationAddress(owner, market, id));
    const read = await readAccounts(rpc, addresses);
    found = [];
    for (const [i, address] of addresses.entries()) {
      if (!read.accounts[i] || unallocated(read.accounts[i])) continue;
      try { found.push(ownedObligation(owner, market, address, read.accounts[i])); } catch { fail('RPC_INVALID'); }
    }
  }
  const listed = !options.skipped?.some(item => item.obligation === '*'), metadataAddress = kaminoUserMetadataAddress(owner);
  /** Whether FloFi may open or use an obligation of this wallet: not one that was referred, nor one whose metadata does not read. */
  const unreferred = (account: RawSolanaAccount | null | undefined): boolean => {
    if (!allocated(account)) return true;
    try { const metadata = decodeKaminoUserMetadata(kaminoData(account, 'USER_METADATA_INVALID')); return metadata.owner === owner && metadata.referrer === NONE; } catch { return false; }
  };
  // The list is an index that can be behind: the accounts of the first ids are read by their address too, as the simulation reads them (`simulateKaminoLending`).
  const vanilla = options.deposits && listed ? Array.from({ length: KAMINO_VANILLA_IDS }, (_, id) => kaminoObligationAddress(owner, market, id)) : [];
  if (!found.length) {
    if (!options.deposits) return [];
    let late: ReturnType<typeof setTimeout> | undefined;
    const own = await Promise.race([readAccounts(rpc, [metadataAddress, ...vanilla]).catch(() => null), new Promise<null>(resolve => { late = setTimeout(() => resolve(null), DEPOSITS_BUDGET_MS); })]);
    clearTimeout(late);
    for (const [i, address] of vanilla.entries()) if (own && allocated(own.accounts[i + 1])) { try { found.push(ownedObligation(owner, market, address, own.accounts[i + 1]!)); } catch { fail('RPC_INVALID'); } }
    if (!found.length) { options.deposits({ accounts: [], complete: listed && own !== null, opens: own !== null && unreferred(own.accounts[0]) }); return []; }
  }
  found.sort((a, b) => a.address < b.address ? -1 : a.address > b.address ? 1 : 0);
  const reservesOf = (o: DecodedKaminoObligation) => [...o.deposits.map(d => d.reserve), ...o.borrows.map(b => b.reserve)];
  const reserveKeys = [...new Set(found.flatMap(f => reservesOf(f.obligation)))], at = found.length + 1;
  // The registered reserves too: what one of their farms issued stays owed after the obligation left it, and only the reserve names the farm.
  const registered = profile.markets.map(item => item.address), more = registered.filter(key => !reserveKeys.includes(key));
  const unlisted = vanilla.filter(address => !found.some(f => f.address === address));
  const read = await readAccounts(rpc, [...found.map(f => f.address), market, ...reserveKeys, ...more, ...options.deposits ? [metadataAddress, ...unlisted] : []]);
  let lendingMarket: DecodedKaminoLendingMarket;
  try { lendingMarket = decodeKaminoLendingMarket(kaminoData(read.accounts[found.length], 'MARKET_INVALID')); } catch { return fail('MARKET_INVALID'); }
  const reserves = new Map<string, DecodedKaminoReserve | null>(reserveKeys.map((key, i) => {
    try { return [key, decodeReserveAccount(read.accounts[at + i])]; } catch { return [key, null]; } }));
  if (options.deposits) {
    const known = new Map([...reserves].flatMap(([key, reserve]) => reserve ? [[key, reserve] as const] : [])), own = at + reserveKeys.length + more.length, ours = unreferred(read.accounts[own]);
    more.forEach((key, i) => { try { known.set(key, decodeReserveAccount(read.accounts[at + reserveKeys.length + i])); } catch { /* An obligation that uses it is not usable. */ } });
    // As they are now, all read together: one that closed meanwhile is gone, and one the list did not have yet is there.
    const now = [...found.map((f, i) => ({ address: f.address, account: read.accounts[i] })), ...unlisted.map((address, i) => ({ address, account: read.accounts[own + 1 + i] }))].filter(item => allocated(item.account))
      .flatMap(({ address, account }) => { try { return [ownedObligation(owner, market, address, account!)]; } catch { return fail('RPC_INVALID'); } }).filter(({ obligation }) => obligation.tag === 0n);
    options.deposits({ opens: ours, complete: listed && now.every(({ address, obligation }) => !unlisted.includes(address) || reservesOf(obligation).every(key => known.has(key))), accounts: now.map(({ address, obligation }) => ({ obligation: address,
      usable: ours && reservesOf(obligation).every(key => known.has(key)) && kaminoObligationManageable(obligation, known) && !obligation.numOfObsoleteDepositReserves && !obligation.numOfObsoleteBorrowReserves })) });
  }
  const views: KaminoObligationView[] = [];
  found.forEach((f, i) => {
    let obligation: DecodedKaminoObligation;
    try { if (!read.accounts[i] || unallocated(read.accounts[i])) { skip(f.address, 'POSITION_CLOSED'); return; } obligation = ownedObligation(owner, market, f.address, read.accounts[i]).obligation; }
    catch { return fail('RPC_INVALID'); }
    const used = reservesOf(obligation);
    if (used.some(key => !reserves.has(key))) { skip(f.address, 'STATE_CHANGED'); return; }
    if (used.some(key => reserves.get(key) === null)) { skip(f.address, 'RESERVE_UNREADABLE'); return; }
    if (used.some(key => reserves.get(key)!.lendingMarket !== market)) { skip(f.address, 'RESERVE_OUTSIDE_MARKET'); return; }
    if (obligation.elevationGroup !== 0 && !kaminoElevationGroup(lendingMarket, obligation.elevationGroup)) { skip(f.address, 'ELEVATION_GROUP_UNKNOWN'); return; }
    // The values rest on the price each reserve keeps, whatever its age: how long that reserve lets it be used goes with it, for every reserve and not only the registered ones.
    const priced = <T extends { readonly reserve: string }>(entry: T) => { const { liquidity, config } = reserves.get(entry.reserve)!;
      return { ...entry, priceValidUntil: Number(liquidity.marketPriceLastUpdatedTs + config.tokenInfo.maxAgePriceSeconds) }; };
    const view = kaminoObligationView(f.address, obligation, reserves as Map<string, DecodedKaminoReserve>, read.slot, 'CHAIN_RECOMPUTED', lendingMarket);
    views.push({ ...view, deposits: view.deposits.map(priced), borrows: view.borrows.map(priced) });
  });
  if (!views.length) return views;
  // What its farms owe it, beside the position and never in the way of it: a reward that cannot be read is said to be unread, and the position stands.
  const reserveOf = (entry: { readonly reserve: string }) => reserves.get(entry.reserve)!;
  const known = new Map<string, DecodedKaminoReserve | null>([...reserves, ...more.map((key, i): [string, DecodedKaminoReserve | null] => { try { return [key, decodeReserveAccount(read.accounts[at + reserveKeys.length + i])]; } catch { return [key, null]; } })]);
  const left = registered.flatMap(key => known.get(key) ?? []);
  const patience = Math.min(options.rewardsBudgetMs ?? 3_000, (options.rewardsBy ?? 5_000) - (Date.now() - started));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const rewards = patience <= 0 || left.length !== registered.length ? null : await Promise.race([readKaminoObligationRewards((keys, slot) => readAccounts(rpc, keys, slot), owner, views.map(view => ({ address: view.obligation,
    farms: kaminoRewardFarms([...view.deposits.map(reserveOf), ...left], [...view.borrows.map(reserveOf), ...left]) })), kaminoFarmUserStateAddress), new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), patience); })]);
  clearTimeout(timer);
  return views.map(view => ({ ...view, rewards: rewards?.get(view.obligation) ?? { ok: false, code: 'KAMINO_FARMS_UNAVAILABLE' } }));
}

/** The obligation after a landed transaction (reconciliation), read at or after `minContextSlot` with every reserve it references. */
export async function readKaminoPositionAfter(rpc: SolanaRpc, review: Pick<SolanaLendingReview, 'protocol' | 'owner' | 'market' | 'position' | 'before' | 'after'>,
  minContextSlot: number): Promise<KaminoObligationView> {
  if (review.protocol !== 'kamino-lend' || review.position.kind !== 'KAMINO_OBLIGATION' || !review.position.address) fail('PROTOCOL_MISMATCH');
  if (!Number.isSafeInteger(minContextSlot) || minContextSlot < 0) fail('RPC_INVALID');
  const address = review.position.address!;
  const known = (view: SolanaLendingReview['before']) => view.model === 'KAMINO_OBLIGATION' ? [...view.deposits, ...view.borrows].map(e => e.reserve) : [];
  let keys = [...new Set([review.market, ...known(review.before), ...known(review.after)])];
  for (let attempt = 0; attempt < 2; attempt++) {
    const read = await readAccounts(rpc, [address, ...keys], minContextSlot);
    let obligation: DecodedKaminoObligation | null = null;
    if (allocated(read.accounts[0])) {
      try { obligation = decodeKaminoObligation(kaminoData(read.accounts[0], 'POSITION_INVALID')); } catch { return fail('POSITION_INVALID'); }
      if (obligation.owner !== review.owner) fail('POSITION_NOT_OWNED');
      if (obligation.lendingMarket !== KAMINO_MAIN_MARKET.address) fail('POSITION_MARKET_MISMATCH');
    }
    const needed = obligation ? [...obligation.deposits.map(d => d.reserve), ...obligation.borrows.map(b => b.reserve)] : [];
    if (needed.some(key => !keys.includes(key))) { keys = [...new Set([...keys, ...needed])]; continue; }
    const reserves = new Map(needed.map(key => [key, decodeReserveAccount(read.accounts[1 + keys.indexOf(key)])]));
    return kaminoObligationView(address, obligation, reserves, read.slot, 'CHAIN_RECOMPUTED');
  }
  return fail('STATE_CHANGED');
}

// ---------------------------------------------------------------------------------------------------------------- simulate
const FUNCTION_IDS: Readonly<Record<SolanaLendingOperationId, string>> = Object.freeze({ supply: 'deposit-reserve-liquidity-and-obligation-collateral-v2',
  borrow: 'borrow-obligation-liquidity-v2', repay: 'repay-obligation-liquidity-v2', withdraw: 'withdraw-obligation-collateral-and-redeem-reserve-collateral-v2' });
/** Rent-exempt sizes FloFi pays for: user metadata, obligation, farm user state, a token account. */
export const KAMINO_ACCOUNT_SIZES = Object.freeze({ userMetadata: K.accounts.userMetadata.size, obligation: K.accounts.obligation.size, farmUserState: K.farmUserStateSize,
  tokenAccount: 165 });
/** FULL repay: the owner's ceiling must cover the debt plus an accrual buffer of max(10 base units, 0.1%). */
export const kaminoRepayBuffer = (debt: bigint) => { const tenth = ceilDiv(debt, 1_000n); return tenth > 10n ? tenth : 10n; };
/** The smallest FULL repay ceiling FloFi accepts for a refreshed Kamino debt (raw units): the debt plus 0.1% (at least 10 units); KLend settles min(ceiling, debt). */
export const kaminoFullRepayCeiling = (debt: bigint): bigint => debt + kaminoRepayBuffer(debt);
function tokenAccountAmount(account: RawSolanaAccount | null | undefined, owner: string, mint: string, code: string): bigint | null {
  if (!account || account.lamports === 0n && account.data.length === 0) return null;
  if (account.owner !== S.token || account.data.length !== 165) fail(code);
  const data = account.data;
  if (pubkey(data, 0) !== mint || pubkey(data, 32) !== owner) fail(code);
  if (data[108] === 2) fail('TOKEN_ACCOUNT_FROZEN');
  if (data[108] !== 1) fail(code);
  return readU64(data, 64);
}
async function rentFor(rpc: SolanaRpc, size: number): Promise<bigint> {
  const value = await rpc('getMinimumBalanceForRentExemption', [size, { commitment: 'confirmed' }]);
  return Number.isSafeInteger(value) && (value as number) > 0 ? BigInt(value as number) : fail('RPC_INVALID');
}
const lamportsOf = (account: RawSolanaAccount | null | undefined) => account?.lamports ?? 0n;

/**
 * Read-only: the isolated Kamino Lend node, chain facts at one slot, the exact v0 message (market lookup table from the chain), a compute probe, the final
 * `simulateTransaction` with post-states, the cluster's fee for the exact bytes, the exact economic effect, the recomputed obligation before and after,
 * FloFi's risk margin and the frozen artifacts. Never signs or sends.
 *
 * The moved amount is the owner's own delta (its token account, or its SOL net of rent and fee) and must equal the obligation's exact post-state change at
 * the simulated reserve's exchange rate. Reserve totals that other users move between the read and the simulation never enter it; the owner's own
 * balances are read at the reviewed slot, so a change to them before the simulation refuses (fail closed).
 */
export async function simulateKaminoLending(workflow: SemanticWorkflow, ownerInput: string, rpc: SolanaRpc, now = Date.now()): Promise<SolanaLendingReview> {
  const intent = solanaLendingIntent(workflow, ownerInput), { profile, owner, asset, amount } = intent, op = intent.fields.operation, mode = intent.fields.mode;
  if (profile.protocol !== 'kamino-lend' || intent.market.product !== 'KAMINO_RESERVE') fail('PROTOCOL_MISMATCH');
  const pin = intent.market as KaminoReserveMarket, marketAddress = pin.lendingMarket, reserveAddress = pin.reserve;
  if (marketAddress !== KAMINO_MAIN_MARKET.address || kaminoMarketAuthority(marketAddress) !== KAMINO_MAIN_MARKET.authority) fail('MARKET_MISMATCH');
  await verifySolanaLendingCluster(rpc, profile.genesisHash, X);
  const metadataAddress = kaminoUserMetadataAddress(owner), ownerAta = ownerTokenAccount(owner, asset), farmKind = op === 'supply' || op === 'withdraw' ? 'COLLATERAL' : 'DEBT';
  // DEFAULT is the owner's single vanilla Main Market obligation: the vanilla ids 0..3 plus every other tag-0 obligation getProgramAccounts lists. Binding
  // DEFAULT needs that complete list: when the call fails for any reason, Simulate fails closed (an explicit position address still works); only the
  // Dashboard's discovery falls back to the vanilla ids, with its DISCOVERY_VANILLA_IDS_ONLY notice.
  const vanilla = Array.from({ length: KAMINO_VANILLA_IDS }, (_, id) => kaminoObligationAddress(owner, marketAddress, id));
  const listed = intent.position !== null ? [] : ((await listKaminoObligations(rpc, owner, marketAddress)) ?? fail('POSITION_DISCOVERY_UNAVAILABLE'))
    .filter(e => e.obligation.tag === 0n && !vanilla.includes(e.address)).map(e => e.address).sort();
  const candidates = intent.position !== null ? [intent.position] : [...vanilla, ...listed];
  const fixed = [owner, marketAddress, reserveAddress, metadataAddress, ownerAta, KAMINO_MAIN_MARKET.lookupTable], base = [...fixed, ...candidates];
  const resolve = (read: Read) => {
    const at = (i: number) => read.accounts[fixed.length + i] ?? null;
    if (intent.position !== null) return { address: intent.position, account: at(0), index: -1 };
    const present = candidates.flatMap((address, index) => allocated(at(index)) ? [{ address, account: at(index), index }] : []);
    if (present.length > 1) fail('POSITION_AMBIGUOUS', { obligations: present.map(p => p.address) });
    return present[0] ?? { address: vanilla[0]!, account: at(0), index: 0 };
  };
  // The reserve names its farm and the obligation its other reserves: when either adds accounts, everything is re-read together at one slot.
  const extrasOf = (read: Read) => {
    const position = resolve(read);
    const r = (() => { try { return decodeReserveAccount(read.accounts[2]); } catch { return null; } })();
    const o = (() => { try { return allocated(position.account) ? decodeKaminoObligation(kaminoData(position.account, 'POSITION_INVALID')) : null; } catch { return null; } })();
    const farm = r ? farmKind === 'COLLATERAL' ? r.farmCollateral : r.farmDebt : NONE;
    const others = o ? [...new Set([...o.deposits.map(d => d.reserve), ...o.borrows.map(b => b.reserve)])].filter(key => key !== reserveAddress) : [];
    return { position: position.address, others, farmState: farm === NONE ? null : kaminoFarmUserStateAddress(farm, position.address) };
  };
  const extraKeys = (e: ReturnType<typeof extrasOf>) => [...e.others, ...e.farmState ? [e.farmState] : []];
  let read = await readAccounts(rpc, base);
  const extras = extrasOf(read);
  if (extraKeys(extras).length) {
    read = await readAccounts(rpc, [...base, ...extraKeys(extras)]);
    const again = extrasOf(read);
    if (again.position !== extras.position || JSON.stringify(extraKeys(again)) !== JSON.stringify(extraKeys(extras))) fail('STATE_CHANGED');
  }
  const [ownerAccount, marketAccount, reserveAccount, metadataAccount, ataAccount, tableAccount] = read.accounts, bound = resolve(read);
  const slot = read.slot, others = extras.others, farmState = extras.farmState, obligationAddress = bound.address, obligationAccount = bound.account;
  // The signer pays the fee and any rent: an ordinary System wallet.
  if (!ownerAccount || ownerAccount.owner !== S.system || ownerAccount.data.length) fail('OWNER_NOT_WALLET');
  let lendingMarket: DecodedKaminoLendingMarket;
  try { lendingMarket = decodeKaminoLendingMarket(kaminoData(marketAccount, 'MARKET_INVALID')); } catch { return fail('MARKET_INVALID'); }
  if (lendingMarket.emergencyMode) fail('MARKET_EMERGENCY_MODE');
  if (op === 'borrow' && lendingMarket.borrowDisabled) fail('BORROW_DISABLED');
  let reserve: DecodedKaminoReserve;
  try { reserve = decodeKaminoReserve(kaminoData(reserveAccount, 'RESERVE_MISMATCH')); } catch { return fail('RESERVE_MISMATCH'); }
  assertKaminoReservePins(pin, reserve);
  if (!isMainMarketActive(reserve)) fail('RESERVE_NOT_ACTIVE');
  const ref: KaminoReserveRef = { address: reserveAddress, reserve };
  // A pre-funded, still unallocated PDA (anyone can send lamports to it) is not created yet: it must never block the owner.
  let metadata: DecodedKaminoUserMetadata | null = null;
  if (allocated(metadataAccount)) {
    try { metadata = decodeKaminoUserMetadata(kaminoData(metadataAccount, 'USER_METADATA_INVALID')); } catch { return fail('USER_METADATA_INVALID'); }
    if (metadata.owner !== owner) fail('USER_METADATA_INVALID');
    // init_obligation copies the user metadata's referrer into the obligation: FloFi never manages referred obligations.
    if (metadata.referrer !== NONE) fail('OBLIGATION_UNSUPPORTED');
  }
  let obligation: DecodedKaminoObligation | null = null;
  if (allocated(obligationAccount)) {
    if (obligationAccount.owner !== KLEND) fail('POSITION_INVALID');
    try { obligation = decodeKaminoObligation(obligationAccount.data); } catch { return fail('POSITION_INVALID'); }
    if (obligation.owner !== owner) fail('POSITION_NOT_OWNED');
    if (obligation.lendingMarket !== marketAddress) fail('POSITION_MARKET_MISMATCH');
  } else if (intent.position !== null || op !== 'supply') fail('POSITION_NOT_FOUND');
  const id = intent.position === null ? bound.index < KAMINO_VANILLA_IDS ? bound.index : kaminoVanillaObligationId(owner, marketAddress, obligationAddress)
    : obligation && obligation.tag === 0n ? kaminoVanillaObligationId(owner, marketAddress, obligationAddress) : null;
  const otherReserves: KaminoReserveRef[] = others.map((address, i) => ({ address, reserve: decodeReserveAccount(read.accounts[base.length + i]) }));
  const reserves = new Map<string, DecodedKaminoReserve>([[reserveAddress, reserve], ...otherReserves.map(o => [o.address, o.reserve] as const)]);
  if (obligation && (id === null || !kaminoObligationManageable(obligation, reserves) || obligation.numOfObsoleteDepositReserves || obligation.numOfObsoleteBorrowReserves))
    fail('OBLIGATION_UNSUPPORTED');
  // Token accounts: the owner's ATA of the asset. For SOL it is the wSOL ATA this transaction wraps into and closes: an existing one is accepted only
  // when its wSOL balance is zero (closing unwraps the whole balance, so the owner's own wrapped SOL is never touched: refused), and every lamport it
  // holds comes back to the owner when it closes (as Jupiter Lend does).
  let ataBefore: bigint | null = null;
  if (allocated(ataAccount)) {
    ataBefore = tokenAccountAmount(ataAccount, owner, asset.mint, 'TOKEN_ACCOUNT_MISMATCH');
    if (asset.native && ataBefore !== 0n) fail('WRAPPED_SOL_ACCOUNT_PRESENT');
  }
  if (!tableAccount || tableAccount.owner !== S.addressLookupTable) fail('LOOKUP_TABLE_UNVERIFIED');
  let table: ReturnType<typeof decodeLookupTable>;
  try { table = decodeLookupTable(tableAccount!.data); } catch { return fail('LOOKUP_TABLE_UNVERIFIED'); }
  if (!table.active) fail('LOOKUP_TABLE_INACTIVE');
  const tables: LookupTables = { [KAMINO_MAIN_MARKET.lookupTable]: table.addresses };
  const farmAccount = farmState ? read.accounts[base.length + others.length] ?? null : null;
  if (allocated(farmAccount) && (farmAccount.owner !== K.farms || farmAccount.data.length !== K.farmUserStateSize)) fail('FARM_STATE_INVALID');
  const initFarm = farmState !== null && !allocated(farmAccount);

  // Operation checks against the read state (the program re-checks its own limits on chain; FloFi refuses what it can see first).
  const before = kaminoObligationView(obligationAddress, obligation, reserves, slot, 'CHAIN_RECOMPUTED');
  const pre = obligationMath(obligation, reserves), totalSf = kaminoReserveTotalSupplySf(reserve), free = kaminoFreeLiquidity(reserve);
  const deposit = obligation?.deposits.find(d => d.reserve === reserveAddress) ?? null, borrow = obligation?.borrows.find(b => b.reserve === reserveAddress) ?? null;
  const liquidationPct = BigInt(reserve.config.disableUsageAsCollOutsideEmode ? 0 : reserve.config.liquidationThresholdPct);
  const factor = reserve.config.borrowFactorPct > 100n ? reserve.config.borrowFactorPct : 100n;
  let actionAmount: bigint, wrap = 0n, expected = amount;
  if (op === 'supply') {
    if (!asset.native && (ataBefore ?? 0n) < amount) fail('INSUFFICIENT_BALANCE');
    if ((totalSf >> 60n) + amount > reserve.config.depositLimit) fail('DEPOSIT_CAP_EXCEEDED');
    if (!deposit && (obligation?.deposits.length ?? 0) >= 8) fail('OBLIGATION_FULL');
    actionAmount = amount; wrap = amount;
  } else if (op === 'borrow') {
    if (!obligation || !pre.deposits.length || pre.borrowLimitSf === 0n) fail('NO_COLLATERAL');
    if (obligation!.borrowingDisabled) fail('BORROW_DISABLED');
    if (reserve.config.originationFeeSf !== 0n) fail('BORROW_FEE_UNSUPPORTED');
    if (amount > free) fail('INSUFFICIENT_LIQUIDITY');
    if ((reserve.liquidity.borrowedAmountSf >> 60n) + amount > reserve.config.borrowLimit ||
        reserve.borrowedAmountOutsideElevationGroup + amount > reserve.config.borrowLimitOutsideElevationGroup) fail('BORROW_CAP_EXCEEDED');
    const cap = BigInt(reserve.config.utilizationLimitBlockBorrowingAbovePct);
    if (cap > 0n && (reserve.liquidity.borrowedAmountSf + (amount << 60n)) * 100n > cap * totalSf) fail('UTILIZATION_CAP_EXCEEDED');
    if (!borrow && obligation!.borrows.length >= 5) fail('OBLIGATION_FULL');
    const projected = pre.adjustedDebtSf + ceilDiv(usdSf(amount << 60n, reserve) * factor, 100n);
    if (2n * projected > pre.liquidationLimitSf) fail('RISK_LIMIT_EXCEEDED');
    actionAmount = amount;
  } else if (op === 'repay') {
    if (!borrow) fail('NO_DEBT');
    const debt = ceilDiv(kaminoDebtSf(borrow!, reserve), ONE), covered = debt + kaminoRepayBuffer(debt);
    if (mode === 'EXACT') { if (amount > debt) fail('AMOUNT_EXCEEDS_DEBT'); }
    else if (amount < covered) fail('REPAY_CEILING_BELOW_DEBT');
    // FULL passes the owner's ceiling, not u64::MAX: KLend settles min(amount, debt), so the whole debt is repaid and never more than the ceiling is taken.
    // The wallet needs only what KLend can take: the debt as read plus the accrual buffer (capped by the ceiling). SOL wraps exactly that and the
    // instruction still names the ceiling; interest beyond the buffer at landing makes the transfer fail, it never takes more than was wrapped.
    const needed = mode === 'FULL' && covered < amount ? covered : amount;
    if (!asset.native && (ataBefore ?? 0n) < needed) fail('INSUFFICIENT_BALANCE');
    actionAmount = amount; wrap = needed;
  } else {
    if (!deposit) fail('NO_DEPOSIT');
    const liquidity = kaminoLiquidityForCollateralSf(reserve, deposit!.depositedAmount) >> 60n;
    if (mode === 'EXACT') {
      if (amount > liquidity) fail('AMOUNT_EXCEEDS_DEPOSIT');
      actionAmount = kaminoCollateralForLiquidity(reserve, amount);
      if (actionAmount > deposit!.depositedAmount) fail('AMOUNT_EXCEEDS_DEPOSIT');
    } else {
      if (obligation!.borrows.length) fail('FULL_WITHDRAW_WITH_DEBT');
      // The authored amount is the owner's expected minimum: a deposit worth less is refused (as Jupiter Lend Earn and vault FULL withdrawals are).
      if (liquidity < amount) fail('AMOUNT_EXCEEDS_DEPOSIT', { available: liquidity.toString() });
      actionAmount = U64_MAX; expected = liquidity;
    }
    if (expected > free) fail('INSUFFICIENT_LIQUIDITY');
    if (pre.borrows.length) {
      const removed = usdSf(expected << 60n, reserve) * liquidationPct / 100n;
      if (2n * pre.adjustedDebtSf > pre.liquidationLimitSf - (removed < pre.liquidationLimitSf ? removed : pre.liquidationLimitSf)) fail('RISK_LIMIT_EXCEEDED');
    }
  }

  // Accounts this transaction creates and keeps (the temporary wSOL account is created and closed inside it). A pre-funded address costs only the shortfall.
  const createObligation = obligation === null, createMetadata = createObligation && metadata === null, createAta = !asset.native && ataBefore === null;
  const [rentMinimum, metadataRent, obligationRent, farmRent, tokenRent] = await Promise.all([rentFor(rpc, 0), createMetadata ? rentFor(rpc, KAMINO_ACCOUNT_SIZES.userMetadata) : 0n,
    createObligation ? rentFor(rpc, KAMINO_ACCOUNT_SIZES.obligation) : 0n, initFarm ? rentFor(rpc, KAMINO_ACCOUNT_SIZES.farmUserState) : 0n, rentFor(rpc, KAMINO_ACCOUNT_SIZES.tokenAccount)]);
  const owed = (rent: bigint, prefunded: bigint) => rent > prefunded ? rent - prefunded : 0n;
  const metadataPrefunded = prefundedLamports(metadataAccount), obligationPrefunded = prefundedLamports(obligationAccount), farmPrefunded = prefundedLamports(farmAccount);
  const ataPrefunded = prefundedLamports(ataAccount);
  const plannedRent = owed(metadataRent, metadataPrefunded) + owed(obligationRent, obligationPrefunded) + owed(farmRent, farmPrefunded) + (createAta ? owed(tokenRent, ataPrefunded) : 0n);
  // SOL: the wSOL account's rent is paid only while it is temporarily created; CloseAccount returns all its lamports (rent, pre-funded or pre-existing).
  const wrappedRefund = asset.native ? lamportsOf(ataAccount) : 0n;
  const ownerBefore = ownerAccount!.lamports, nativeSpend = asset.native ? wrap : 0n, temporary = asset.native && !allocated(ataAccount) ? owed(tokenRent, ataPrefunded) : 0n;
  const affordable = (fee: bigint) => ownerBefore >= nativeSpend + plannedRent + fee + temporary && ownerBefore - nativeSpend - plannedRent - fee >= rentMinimum;
  const shortfall = asset.native && (op === 'supply' || op === 'repay') ? 'INSUFFICIENT_BALANCE' : 'INSUFFICIENT_SOL';
  if (!affordable(BigInt(profile.baseFeeLamports))) fail(shortfall);

  const action = op === 'supply' ? kaminoDepositV2Instruction : op === 'borrow' ? kaminoBorrowV2Instruction : op === 'repay' ? kaminoRepayV2Instruction : kaminoWithdrawV2Instruction;
  const body: SolanaInstruction[] = [...asset.native ? wrapSolInstructions(owner, wrap) : [createAtaIdempotent(owner, owner, asset.mint, S.token)],
    ...createMetadata ? [kaminoInitUserMetadataInstruction(owner)] : [], ...createObligation ? [kaminoInitObligationInstruction(owner, marketAddress, 0)] : [],
    ...initFarm ? [kaminoInitObligationFarmsForReserveInstruction({ owner, obligation: obligationAddress, reserve: ref, mode: farmKind === 'COLLATERAL' ? 0 : 1 })] : [],
    ...otherReserves.map(kaminoRefreshReserveInstruction), kaminoRefreshReserveInstruction(ref), kaminoRefreshObligationInstruction(marketAddress, obligationAddress, obligation),
    action({ owner, obligation: obligationAddress, reserve: ref, amount: actionAmount, userTokenAccount: ownerAta }), ...asset.native ? [closeWrappedSolInstruction(owner)] : []];
  const instructionsAt = (units: number, price: string) => [setComputeUnitLimit(units), ...setComputeUnitPrice(price), ...body];
  const latestRead = await rpc('getLatestBlockhash', [{ commitment: 'confirmed' }]);
  let blockhash: string, latest: Record<string, unknown>;
  try { latest = rpcContextValue(latestRead); blockhash = solanaAddress(latest.blockhash); } catch { return fail('RPC_INVALID'); }
  const lastValidBlockHeight = latest.lastValidBlockHeight;
  if (!Number.isSafeInteger(lastValidBlockHeight)) fail('RPC_INVALID');
  const compile = (units: number, price: string) => compileSolanaLendingMessage(owner, instructionsAt(units, price), blockhash, tables, X);
  const watched = [owner, ownerAta, obligationAddress, reserveAddress, metadataAddress, ...others, ...farmState ? [farmState] : []];
  // The compute probe carries no priority fee: priced at the maximum limit it could exhaust a near-maximum SOL deposit's reserve on its own.
  const probe = await simulateSolanaMessage(rpc, compile(profile.maximumComputeUnits, '0'), watched, X);
  const units = Math.min(profile.maximumComputeUnits, Math.ceil(probe.unitsConsumed * 1.2) + 10_000), price = profile.computeUnitPriceMicroLamports;
  const estimated = BigInt(profile.baseFeeLamports) + ceilDiv(BigInt(units) * BigInt(price), 1_000_000n);
  if (!affordable(estimated)) fail(shortfall);
  const messageBytes = compile(units, price);
  assertMessageRoundTrip(messageBytes, instructionsAt(units, price), owner, tables, X);
  const final = await simulateSolanaMessage(rpc, messageBytes, watched, X);
  // Ask the cluster to price these exact bytes, including the reviewed compute budget. A null price means the blockhash is unusable.
  const priced = solanaRecord(await rpc('getFeeForMessage', [toBase64(messageBytes), { commitment: 'confirmed' }]), `${X}_RPC_INVALID`);
  if (!Number.isSafeInteger(priced.value) || (priced.value as number) <= 0) fail('FEE_UNAVAILABLE');
  const fee = BigInt(priced.value as number);
  if (!affordable(fee)) fail(shortfall);

  // Exact economic effect from the simulated post-states.
  const [ownerPost, ataPost, obligationPost, reservePost, metadataPost, ...rest] = final.accounts;
  const otherPosts = rest.slice(0, others.length), farmPost = farmState ? rest[others.length] ?? null : null;
  let reserveAfter: DecodedKaminoReserve, obligationAfter: DecodedKaminoObligation;
  try { reserveAfter = decodeKaminoReserve(kaminoData(reservePost, 'SIMULATION_INVALID')); } catch { return fail('SIMULATION_INVALID'); }
  try { obligationAfter = decodeKaminoObligation(kaminoData(obligationPost, 'SIMULATED_POSITION_MISMATCH')); } catch { return fail('SIMULATED_POSITION_MISMATCH'); }
  if (obligationAfter.owner !== owner || obligationAfter.lendingMarket !== marketAddress || obligationAfter.elevationGroup !== 0) fail('SIMULATED_POSITION_MISMATCH');
  const reservesAfter = new Map<string, DecodedKaminoReserve>([[reserveAddress, reserveAfter], ...otherPosts.map((account, i) => {
    try { return [others[i]!, decodeKaminoReserve(kaminoData(account, 'SIMULATION_INVALID'))] as const; } catch { return fail('SIMULATION_INVALID'); } })]);
  // A created account holds max(rent, pre-funded lamports); `lamports` is its rent-exempt balance and the owner pays only the shortfall.
  const setup: SolanaLendingSetupAccount[] = [];
  let rentPaid = 0n;
  const created = (kind: SolanaLendingSetupAccount['kind'], address: string, account: RawSolanaAccount | undefined, programOwner: string, size: number, rent: bigint,
    prefunded: bigint, recoverable: boolean) => {
    if (!account || account.owner !== programOwner || account.data.length !== size || account.lamports !== (rent > prefunded ? rent : prefunded)) fail('ACCOUNT_RENT_MISMATCH');
    setup.push({ kind, address, lamports: rent.toString(), recoverable }); rentPaid += owed(rent, prefunded);
  };
  if (createMetadata) created('USER_METADATA', metadataAddress, metadataPost, KLEND, KAMINO_ACCOUNT_SIZES.userMetadata, metadataRent, metadataPrefunded, false);
  if (createObligation) created('OBLIGATION', obligationAddress, obligationPost, KLEND, KAMINO_ACCOUNT_SIZES.obligation, obligationRent, obligationPrefunded, false);
  if (initFarm) created('FARM_USER_STATE', farmState!, farmPost, K.farms, KAMINO_ACCOUNT_SIZES.farmUserState, farmRent, farmPrefunded, false);
  if (createAta) created('ASSOCIATED_TOKEN_ACCOUNT', ownerAta, ataPost, S.token, KAMINO_ACCOUNT_SIZES.tokenAccount, tokenRent, ataPrefunded, true);
  const ownerAfter = lamportsOf(ownerPost), ownerDelta = ownerAfter - ownerBefore, sign = op === 'supply' || op === 'repay' ? -1n : 1n;
  let ataAfter: bigint | null = null, moved: bigint[];
  if (asset.native) {
    // The wSOL account is closed to the owner (with any lamports it held before: pre-funded at its address, or an existing empty account's rent). The
    // simulator may or may not debit the fee from the payer: both readings are candidates and the obligation's exact change below selects exactly one.
    if (!closedOrAbsent(ataPost)) fail('SIMULATED_AMOUNT_MISMATCH');
    const net = ownerDelta + rentPaid - wrappedRefund;
    moved = [sign * net, sign * (net + fee)];
  } else {
    ataAfter = tokenAccountAmount(ataPost, owner, asset.mint, 'SIMULATED_AMOUNT_MISMATCH');
    if (ataAfter === null) fail('SIMULATED_AMOUNT_MISMATCH');
    moved = [sign * (ataAfter! - (ataBefore ?? 0n))];
    if (ownerDelta !== -rentPaid && ownerDelta !== -rentPaid - fee) fail('SIMULATED_AMOUNT_MISMATCH', { delta: ownerDelta.toString() });
  }
  // The obligation's exact change at the simulated reserve state (KLend's own rounding; one 2^-60 unit of BigFraction slack, one base unit for cTokens).
  const near = (a: bigint, b: bigint, slack = 1n) => a - b <= slack && b - a <= slack;
  const debtAfter = obligationAfter.borrows.find(b => b.reserve === reserveAddress), depositAfter = obligationAfter.deposits.find(d => d.reserve === reserveAddress);
  const tPost = kaminoReserveTotalSupplySf(reserveAfter), mPost = reserveAfter.collateral.mintTotalSupply, rateAfter = reserveAfter.liquidity.cumulativeBorrowRateBsf;
  /** The pre-existing borrow as this simulation's refresh_obligation accrued it. */
  const refreshedSf = !borrow ? 0n : borrow.cumulativeBorrowRateBsf > 0n && rateAfter >= borrow.cumulativeBorrowRateBsf ? borrow.borrowedAmountSf * rateAfter / borrow.cumulativeBorrowRateBsf
    : fail('SIMULATED_POSITION_MISMATCH');
  let effect: (x: bigint) => boolean;
  if (op === 'supply') {
    // KLend mints floor(amount x supply / total) cTokens and takes ceil(cTokens x total / supply) <= amount (the rate before the deposit).
    const minted = (depositAfter?.depositedAmount ?? 0n) - (deposit?.depositedAmount ?? 0n), mPre = mPost - minted;
    if (minted <= 0n || mPre <= 0n) fail('SIMULATED_POSITION_MISMATCH');
    effect = x => { const tPre = tPost - (x << 60n); return x <= amount && tPre > 0n && near(minted, amount * mPre * ONE / tPre) && near(x, ceilDiv(minted * tPre, mPre * ONE)); };
  } else if (op === 'borrow') {
    if (!debtAfter || debtAfter.cumulativeBorrowRateBsf !== rateAfter || !near(debtAfter.borrowedAmountSf - refreshedSf, amount << 60n, 2n)) fail('SIMULATED_POSITION_MISMATCH');
    effect = x => x === amount;
  } else if (op === 'repay') {
    const settled = refreshedSf - (debtAfter?.borrowedAmountSf ?? 0n), owedDebt = ceilDiv(refreshedSf, ONE);
    if (mode === 'FULL' && debtAfter) fail(owedDebt > amount ? 'REPAY_CEILING_BELOW_DEBT' : 'SIMULATED_POSITION_MISMATCH');
    if (mode === 'EXACT' && !(debtAfter ? near(settled, amount << 60n, 2n) : owedDebt === amount)) fail('SIMULATED_POSITION_MISMATCH');
    effect = x => mode === 'EXACT' ? x === amount : x === owedDebt && x <= amount;
  } else {
    // KLend burns exactly the cTokens (all of them for u64::MAX) and pays floor(cTokens x total / supply) at the rate before the withdrawal.
    const burned = deposit!.depositedAmount - (depositAfter?.depositedAmount ?? 0n);
    if (burned !== (mode === 'FULL' ? deposit!.depositedAmount : actionAmount) || mode === 'FULL' && depositAfter) fail('SIMULATED_POSITION_MISMATCH');
    effect = x => near(x, burned * (tPost + (x << 60n)) / ((mPost + burned) * ONE)) && x >= amount;
  }
  const matched = moved.filter(x => x > 0n && effect(x));
  if (matched.length !== 1) fail('SIMULATED_AMOUNT_MISMATCH', { candidates: moved.map(String) });
  const simulated = matched[0]!;
  const after = kaminoObligationView(obligationAddress, obligationAfter, reservesAfter, slot, 'SIMULATED'), risk = kaminoRiskCheck(op, after, profile);
  if (risk.applies && !risk.passed) fail('RISK_LIMIT_EXCEEDED', { measuredBps: risk.measuredBps, limitBps: risk.limitBps });

  const expiresAt = new Date(now + profile.reviewTtlSeconds * 1000).toISOString(), observedAt = new Date(now).toISOString();
  const message = toBase64(messageBytes), messageHash = sha256Hex(messageBytes), maximumNetworkCost = fee + rentPaid;
  // A FULL withdraw must deliver at least the authored expected amount, never more than the simulation showed (min of both; the simulation already
  // proved it is at least the authored amount): the reconciler's minimum is what the owner authorized, not interest the protocol may not credit.
  const maximumSpend = op === 'supply' || op === 'repay' ? amount : 0n;
  const minimumReceive = op === 'borrow' ? amount : op === 'withdraw' ? mode === 'EXACT' || simulated > amount ? amount : simulated : 0n;
  const tokens: SolanaLendingTokenDelta[] = [lendingTokenDelta(ownerAta, asset.mint, asset.decimals, asset.native ? 'WRAPPED_SOL' : 'ASSET', ataBefore, ataAfter)];
  const instructions = instructionsAt(units, price).map(ix => ({ programId: ix.programId, name: kaminoInstructionName(ix) }));
  const position = { kind: 'KAMINO_OBLIGATION' as const, address: obligationAddress, id: String(id), created: createObligation };
  const stateArtifact = { slot, market: marketAddress, reserve: reserveAddress, reserveLastUpdateSlot: reserve.lastUpdateSlot.toString(), obligation: obligationAddress,
    action: { operation: op, mode, argument: actionAmount.toString() }, before, after, setup, lookupTable: KAMINO_MAIN_MARKET.lookupTable, lookupTableEntries: table.addresses.length };
  const artifacts = buildSolanaLendingArtifacts({ intent, workflow, stateArtifact, messageHash, programs: [{ address: KLEND, version: SOLANA_LENDING_PROGRAM_VERSION, functionId: FUNCTION_IDS[op] }],
    maximumSpend, minimumReceive, maximumNetworkCostLamports: maximumNetworkCost, lastValidBlockHeight: lastValidBlockHeight as number, observedAt, expiresAt, risk });
  return finishSolanaLendingReview(intent, workflow, { simulatedAmount: simulated.toString(), maximumSpend: maximumSpend.toString(), minimumReceive: minimumReceive.toString(),
    position, before, after, risk, setup, accountCreationLamports: rentPaid.toString(), instructions, provider: null, state: { slot, ownerLamports: ownerBefore.toString() },
    blockhash, lastValidBlockHeight: lastValidBlockHeight as number, computeUnitLimit: units, computeUnitPrice: price, estimatedFeeLamports: fee.toString(),
    maximumNetworkCostLamports: maximumNetworkCost.toString(), message, messageHash, unsignedTransaction: toBase64(unsignedTransactionBytes(messageBytes)), lookupTables: tables,
    simulationResult: { slot, unitsConsumed: final.unitsConsumed, logs: final.logs, ownerLamportsBefore: ownerBefore.toString(), ownerLamportsAfter: ownerAfter.toString(), tokens },
    artifacts, expiresAt });
}
