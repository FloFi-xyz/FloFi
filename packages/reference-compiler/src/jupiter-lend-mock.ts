// SPDX-License-Identifier: AGPL-3.0-only
import { sha256 } from '@noble/hashes/sha2.js';
import { JUPITER_LEND_MAINNET, JUPITER_LEND_PROGRAM, SOLANA_LENDING_SYSTEM, type JupiterEarnMarket, type JupiterVaultMarket } from '@defi-workflow-engine/action-registry';
import { associatedTokenAddress, base58Decode, base58Encode, decompileMessageV0, fromBase64, parseMessageV0, parseTransaction, publicKeyBytes, readU64, toBase64,
  u32Bytes, u64Bytes, verifyEd25519, type LookupTables, type SolanaInstruction } from './solana.js';
import { decodeJupiterLending, decodeJupiterOracle, decodeJupiterPosition, decodeJupiterRewardsRateModel, decodeJupiterTick, decodeJupiterTokenReserve,
  decodeJupiterUserBorrowPosition, decodeJupiterUserSupplyPosition, decodeJupiterVaultConfig, decodeJupiterVaultMetadata, decodeJupiterVaultState, i128Bytes,
  jupiterDebtRatioBps, jupiterEarnExchangePrice, jupiterFinalTick, jupiterLendPda, jupiterLiquidityExchangePrices, jupiterPositionAmounts, jupiterRatioAtTick,
  jupiterVaultBorrowable, jupiterVaultExchangePrices, jupiterVaultWithdrawable, jupiterWithdrawable, readI128, JUPITER_LEND_I128_MIN, JUPITER_LEND_TICKS,
  JUPITER_LEND_VAULT_ACCOUNTS, JUPITER_LEND_READ_SIMULATION_PAYER, type JupiterVaultConfig, type JupiterVaultState } from './jupiter-lend.js';

/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a MOCKED deterministic Solana mainnet-beta cluster running the Jupiter Lend programs FloFi uses
 * (Earn deposit/withdraw/redeem; vault init_position, init_tick, init_tick_id_liquidation, init_branch and operate with the +1 rounding,
 * tick/dust bookkeeping and the collateral-factor check; the oracle's get_exchange_rate_operate return data, trailing zeros trimmed like the
 * runtime), plus an in-memory loopback of the official Lend API `POST /borrow/operate-instructions` that builds init_position? + operate from
 * the mock state like the official builder. It can be seeded from REAL captured mainnet account bytes (PUBLIC_READ_ONLY fixture) or runs on
 * synthetic state. Fault injection: tampered provider output, failed simulation, interest accrual (clock), oracle without return data,
 * RPC error after landing, dropped submissions, deposit/payback rounding that differs between Review and landing, a program whose Position
 * effect differs from its transfers. Nothing here is public evidence; nothing touches a network.
 */
const JL = JUPITER_LEND_PROGRAM, S = SOLANA_LENDING_SYSTEM, WSOL = 'So11111111111111111111111111111111111111112', E12 = 10n ** 12n;
const RENT = (size: number) => BigInt(128 + size) * 6_960n;
const METAPLEX_METADATA_SIZE = 607;
export const MOCKED_JUPITER_LEND_ERRORS = Object.freeze({ insufficientFunds: 1, depositInsignificant: 6001, withdrawLimit: 6002, sharesInsufficient: 6003,
  invalidNextPositionId: 6010, notOwner: 6011, aboveCollateralFactor: 6012, debtTooLow: 6013, borrowLimit: 6014, invalidAccount: 6015, tickNotInitialized: 6016,
  oracleMismatch: 6017, accountExists: 6018, withdrawTooMuch: 6019, oracleNonce: 6020 });
const ERR = MOCKED_JUPITER_LEND_ERRORS;
type Account = { lamports: bigint; owner: string; data: Uint8Array; executable: boolean };
type Store = Map<string, Account>;
export type MockedJupiterLendSeed = Readonly<Record<string, { readonly owner: string; readonly lamports: string; readonly data: string; readonly executable?: boolean;
  readonly missing?: boolean }>>;
export type MockedOperateResponse = { nftId: number; instructions: { programId: string; accounts: { pubkey: string; isSigner: boolean; isWritable: boolean }[]; data: string }[];
  addressLookupTableAddresses: string[] };
export type MockedJupiterLendOptions = {
  /** Real captured account bytes (address → owner, lamports, base64 data) of the pinned Jupiter Lend markets; synthetic state otherwise. */
  seed?: MockedJupiterLendSeed;
  /** Unix seconds of the mock clock (interest accrues against it; `advanceTime` moves it). */
  nowSeconds?: number;
  /** Operate oracle price per oracle account (1e15, debt per collateral, 9-decimal normalized). */
  oraclePrices?: Readonly<Record<string, bigint>>;
  /** The oracle answers without return data (as an RPC that drops it would). */
  oracleWithoutReturnData?: boolean;
  genesisHash?: string;
  send?: 'OK' | 'RPC_ERROR_AFTER_LANDING' | 'RPC_ERROR_DROPPED' | 'DROPPED'; confirmationDelay?: number;
  /** Every simulation (or those whose instructions match) fails with a program error and logs. */
  failSimulation?: boolean | ((instructions: readonly SolanaInstruction[]) => boolean);
  /** Mutate the loopback API's response before it is returned (tamper tests). */
  tamperOperate?: (response: MockedOperateResponse, body: Readonly<Record<string, unknown>>) => void;
  /** Like the official API, add the owner's borrow-token ATA creation when it is missing (default true). */
  apiCreatesBorrowAta?: boolean;
  /** Minimum non-zero debt per vault in debt-token native units (default 1 whole token). */
  minimumBorrowing?: bigint;
  /**
   * Whether operate's deposit and EXACT payback take one extra base unit ('UP', the default, like most mainnet landings) or exactly the amount
   * ('EXACT', as when the exchange price rounds the other way: mainnet tx 3Z1E6h2y… moved 165696410 for 165696410). Read at execution time;
   * `setOperateRounding` switches it between a Review's simulation and the landing.
   */
  operateRounding?: 'UP' | 'EXACT';
  /** operate also stores the vault exchange prices it computed (not what the mainnet program does; default false). */
  storeVaultPrices?: boolean;
  /** getBlock answers as for a skipped (or not yet finalized) slot: no absence can be proven. */
  blocksUnavailable?: boolean;
  /** Mutate the Position operate writes, after the token movements (a program whose position effect differs from its transfers). */
  tamperPostPosition?: (position: { isSupplyOnly: boolean; tick: number; tickId: number; supplyAmount: bigint; dustDebtAmount: bigint }, operate: { newCol: bigint; newDebt: bigint }) => void;
};
const dv = (d: Uint8Array) => new DataView(d.buffer, d.byteOffset, d.byteLength);
const w8 = (d: Uint8Array, o: number, v: number) => { d[o] = v; };
const w16 = (d: Uint8Array, o: number, v: number) => dv(d).setUint16(o, v, true);
const wi16 = (d: Uint8Array, o: number, v: number) => dv(d).setInt16(o, v, true);
const w32 = (d: Uint8Array, o: number, v: number) => dv(d).setUint32(o, v >>> 0, true);
const wi32 = (d: Uint8Array, o: number, v: number) => dv(d).setInt32(o, v, true);
const w64 = (d: Uint8Array, o: number, v: bigint) => dv(d).setBigUint64(o, v < 0n ? 0n : v, true);
const w128 = (d: Uint8Array, o: number, v: bigint) => { w64(d, o, v & 0xffff_ffff_ffff_ffffn); w64(d, o + 8, v >> 64n); };
const wkey = (d: Uint8Array, o: number, k: string) => d.set(publicKeyBytes(k), o);
const withDisc = (hex: string, size: number) => { const d = new Uint8Array(size); d.set(Buffer.from(hex, 'hex'), 0); return d; };
const A = JL.accounts, V = JUPITER_LEND_VAULT_ACCOUNTS;

// ---------------------------------------------------------------------------------------------------------------- encoders (synthetic state, tests)
export function encodeMockedTokenAccount(mint: string, owner: string, amount: bigint): Uint8Array {
  const d = new Uint8Array(165); wkey(d, 0, mint); wkey(d, 32, owner); w64(d, 64, amount); d[108] = 1;
  if (mint === WSOL) { w32(d, 109, 1); w64(d, 113, RENT(165)); }
  return d;
}
export function encodeMockedMint(decimals: number, supply: bigint, mintAuthority: string | null = null): Uint8Array {
  const d = new Uint8Array(82); if (mintAuthority) { w32(d, 0, 1); wkey(d, 4, mintAuthority); } w64(d, 36, supply); d[44] = decimals; d[45] = 1; return d;
}
export function encodeMockedLending(v: { mint: string; fTokenMint: string; lendingId: number; decimals: number; rewardsRateModel: string; liquidityExchangePrice: bigint;
  tokenExchangePrice: bigint; lastUpdateTimestamp: bigint; tokenReservesLiquidity: string; supplyPositionOnLiquidity: string }): Uint8Array {
  const d = withDisc(A.lending.discriminator, A.lending.size);
  wkey(d, 8, v.mint); wkey(d, 40, v.fTokenMint); w16(d, 72, v.lendingId); w8(d, 74, v.decimals); wkey(d, 75, v.rewardsRateModel); w64(d, 107, v.liquidityExchangePrice);
  w64(d, 115, v.tokenExchangePrice); w64(d, 123, v.lastUpdateTimestamp); wkey(d, 131, v.tokenReservesLiquidity); wkey(d, 163, v.supplyPositionOnLiquidity); w8(d, 195, 255);
  return d;
}
export function encodeMockedTokenReserve(v: { mint: string; vault: string; borrowRate: number; feeOnInterest: number; lastUtilization: number; lastUpdateTimestamp: bigint;
  supplyExchangePrice: bigint; borrowExchangePrice: bigint; maxUtilization: number; totalSupplyWithInterest: bigint; totalSupplyInterestFree: bigint;
  totalBorrowWithInterest: bigint; totalBorrowInterestFree: bigint; totalClaimAmount: bigint }): Uint8Array {
  const d = withDisc(A.tokenReserve.discriminator, A.tokenReserve.size);
  wkey(d, 8, v.mint); wkey(d, 40, v.vault); w16(d, 72, v.borrowRate); w16(d, 74, v.feeOnInterest); w16(d, 76, v.lastUtilization); w64(d, 78, v.lastUpdateTimestamp);
  w64(d, 86, v.supplyExchangePrice); w64(d, 94, v.borrowExchangePrice); w16(d, 102, v.maxUtilization); w64(d, 104, v.totalSupplyWithInterest);
  w64(d, 112, v.totalSupplyInterestFree); w64(d, 120, v.totalBorrowWithInterest); w64(d, 128, v.totalBorrowInterestFree); w64(d, 136, v.totalClaimAmount);
  return d;
}
export function encodeMockedUserSupplyPosition(v: { protocol: string; mint: string; amount: bigint; withdrawalLimit: bigint; lastUpdate: bigint; expandPct: number;
  expandDuration: number; baseWithdrawalLimit: bigint }): Uint8Array {
  const d = withDisc(A.userSupplyPosition.discriminator, A.userSupplyPosition.size);
  wkey(d, 8, v.protocol); wkey(d, 40, v.mint); w8(d, 72, 1); w64(d, 73, v.amount); w64(d, 81, v.withdrawalLimit); w64(d, 97, v.lastUpdate); w16(d, 105, v.expandPct);
  w32(d, 107, v.expandDuration); w64(d, 115, v.baseWithdrawalLimit);
  return d;
}
export function encodeMockedUserBorrowPosition(v: { protocol: string; mint: string; amount: bigint; debtCeiling: bigint; lastUpdate: bigint; expandPct: number;
  expandDuration: number; baseDebtCeiling: bigint; maxDebtCeiling: bigint }): Uint8Array {
  const d = withDisc(A.userBorrowPosition.discriminator, A.userBorrowPosition.size);
  wkey(d, 8, v.protocol); wkey(d, 40, v.mint); w8(d, 72, 1); w64(d, 73, v.amount); w64(d, 81, v.debtCeiling); w64(d, 89, v.lastUpdate); w16(d, 97, v.expandPct);
  w32(d, 99, v.expandDuration); w64(d, 103, v.baseDebtCeiling); w64(d, 111, v.maxDebtCeiling);
  return d;
}
export function encodeMockedRewardsRateModel(v: { mint: string; startTvl: bigint; duration: bigint; startTime: bigint; yearlyReward: bigint }): Uint8Array {
  const d = withDisc(A.lendingRewardsRateModel.discriminator, A.lendingRewardsRateModel.size);
  wkey(d, 8, v.mint); w64(d, 40, v.startTvl); w64(d, 48, v.duration); w64(d, 56, v.startTime); w64(d, 64, v.yearlyReward); w8(d, 88, 255);
  return d;
}
export function encodeMockedVaultConfig(v: Omit<JupiterVaultConfig, 'rebalancer'> & { rebalancer?: string }): Uint8Array {
  const d = withDisc(A.vaultConfig.discriminator, A.vaultConfig.size);
  w16(d, 8, v.vaultId); wi16(d, 10, v.supplyRateMagnifier); wi16(d, 12, v.borrowRateMagnifier); w16(d, 14, v.collateralFactor); w16(d, 16, v.liquidationThreshold);
  w16(d, 18, v.liquidationMaxLimit); w16(d, 20, v.withdrawGap); w16(d, 22, v.liquidationPenalty); w8(d, 24, v.borrowFee); w8(d, 25, v.vaultType); wkey(d, 26, v.oracle);
  wkey(d, 58, v.rebalancer ?? S.system); wkey(d, 90, v.liquidityProgram); wkey(d, 122, v.oracleProgram); wkey(d, 154, v.supplyToken); wkey(d, 186, v.borrowToken); w8(d, 218, 255);
  return d;
}
export function encodeMockedVaultState(v: JupiterVaultState): Uint8Array {
  const d = withDisc(A.vaultState.discriminator, A.vaultState.size);
  w16(d, 8, v.vaultId); w8(d, 10, v.branchLiquidated ? 1 : 0); wi32(d, 11, v.topmostTick); w32(d, 15, v.currentBranchId); w32(d, 19, v.totalBranchId); w64(d, 23, v.totalSupply);
  w64(d, 31, v.totalBorrow); w32(d, 39, v.totalPositions); w128(d, 43, v.absorbedDebtAmount); w128(d, 59, v.absorbedColAmount); w64(d, 75, v.absorbedDustDebt);
  w64(d, 83, v.liquiditySupplyExchangePrice); w64(d, 91, v.liquidityBorrowExchangePrice); w64(d, 99, v.vaultSupplyExchangePrice); w64(d, 107, v.vaultBorrowExchangePrice);
  w32(d, 115, v.nextPositionId); w64(d, 119, v.lastUpdateTimestamp);
  return d;
}
export function encodeMockedVaultMetadata(vaultId: number, lookupTable: string, supplyDecimals: number, borrowDecimals: number): Uint8Array {
  const d = withDisc(A.vaultMetadata.discriminator, A.vaultMetadata.size); w16(d, 8, vaultId); wkey(d, 10, lookupTable); w8(d, 42, supplyDecimals); w8(d, 43, borrowDecimals); return d;
}
export function encodeMockedPosition(v: { vaultId: number; nftId: number; positionMint: string; isSupplyOnly: boolean; tick: number; tickId: number; supplyAmount: bigint;
  dustDebtAmount: bigint }): Uint8Array {
  const d = withDisc(A.position.discriminator, A.position.size);
  w16(d, 8, v.vaultId); w32(d, 10, v.nftId); wkey(d, 14, v.positionMint); w8(d, 46, v.isSupplyOnly ? 1 : 0); wi32(d, 47, v.tick); w32(d, 51, v.tickId); w64(d, 55, v.supplyAmount);
  w64(d, 63, v.dustDebtAmount);
  return d;
}
export function encodeMockedTick(vaultId: number, tick: number, totalIds = 0, isLiquidated = false): Uint8Array {
  const d = withDisc(V.tick.discriminator, V.tick.size); w16(d, 8, vaultId); wi32(d, 10, tick); w8(d, 14, isLiquidated ? 1 : 0); w32(d, 15, totalIds); return d;
}
export function encodeMockedBranch(vaultId: number, branchId: number): Uint8Array {
  const d = withDisc(V.branch.discriminator, V.branch.size); w16(d, 8, vaultId); w32(d, 10, branchId); wi32(d, 15, JUPITER_LEND_TICKS.init); return d;
}
/** Metaplex MetadataV1 of a position NFT like the vaults program writes it (key 4, update authority = vault_admin, name 'jupiter vault <id>'). */
export function encodeMockedPositionMetadata(vaultId: number, mint: string, updateAuthority: string = JL.vaultAdmin): Uint8Array {
  const d = new Uint8Array(METAPLEX_METADATA_SIZE), text = (o: number, value: string, size: number) => { w32(d, o, size); d.set(new TextEncoder().encode(value), o + 4); return o + 4 + size; };
  d[0] = 4; wkey(d, 1, updateAuthority); wkey(d, 33, mint);
  text(text(text(65, `jupiter vault ${vaultId}`, 32), `jv${vaultId}`, 10), `https://cdn.instadapp.io/solana/vaults/metadata/${vaultId}.json`, 200);
  return d;
}
export function encodeMockedOracle(nonce: number, sources: readonly string[]): Uint8Array {
  const d = withDisc(A.oracle.discriminator, 279); w16(d, 8, nonce); w32(d, 10, sources.length);
  sources.forEach((s, i) => { const o = 14 + i * 66; wkey(d, o, s); w128(d, o + 33, 1n); w128(d, o + 49, 1n); d[o + 65] = 4; });
  d[14 + sources.length * 66] = 255;
  return d;
}
export function encodeMockedLookupTable(addresses: readonly string[]): Uint8Array {
  const d = new Uint8Array(56 + 32 * addresses.length); w32(d, 0, 1); w64(d, 4, 0xffff_ffff_ffff_ffffn); addresses.forEach((a, i) => wkey(d, 56 + 32 * i, a)); return d;
}

// ---------------------------------------------------------------------------------------------------------------- synthetic state
const label = (text: string) => base58Encode(sha256(new TextEncoder().encode('flofi-jupiter-lend-mock:' + text)));
const DEFAULT_PRICE = 70_384_627_670_000_000n;
function syntheticStore(nowSeconds: bigint): Store {
  const store: Store = new Map(), put = (k: string, owner: string, data: Uint8Array, lamports = RENT(data.length)) => store.set(k, { lamports, owner, data, executable: false });
  const liquidity = jupiterLendPda.liquidity(), assets = JUPITER_LEND_MAINNET.markets.filter((m): m is JupiterEarnMarket => m.product === 'JUPITER_EARN');
  put(jupiterLendPda.lendingAdmin(), JL.lending, withDisc('2a0821dca328d205', 431)); put(liquidity, JL.liquidity, withDisc('36fcf9e289ac793a', 74)); put(jupiterLendPda.vaultAdmin(), JL.vaults, withDisc('5861a0756627672c', 399));
  for (const m of assets) {
    const mint = m.asset.mint, sEx = 1_050_000_000_000n, bEx = 1_068_000_000_000n, supplyRaw = 400_000n * 10n ** BigInt(m.asset.decimals + 6), borrowRaw = supplyRaw * 85n / 100n;
    put(mint, S.token, encodeMockedMint(m.asset.decimals, 10n ** 18n));
    put(m.tokenReserve, JL.liquidity, encodeMockedTokenReserve({ mint, vault: m.liquidityVault, borrowRate: 500, feeOnInterest: 1000, lastUtilization: 8800, lastUpdateTimestamp: nowSeconds - 60n,
      supplyExchangePrice: sEx, borrowExchangePrice: bEx, maxUtilization: 10_000, totalSupplyWithInterest: supplyRaw, totalSupplyInterestFree: 0n, totalBorrowWithInterest: borrowRaw,
      totalBorrowInterestFree: 0n, totalClaimAmount: 0n }));
    put(jupiterLendPda.rateModel(mint), JL.liquidity, withDisc(A.rateModel.discriminator, A.rateModel.size));
    const earnSupplyRaw = supplyRaw / 2n, fSupply = earnSupplyRaw * sEx / E12 * E12 / 1_070_000_000_000n;
    put(m.fTokenMint, S.token, encodeMockedMint(m.asset.decimals, fSupply, jupiterLendPda.lendingAdmin()));
    put(m.lending, JL.lending, encodeMockedLending({ mint, fTokenMint: m.fTokenMint, lendingId: 1, decimals: m.asset.decimals, rewardsRateModel: m.rewardsRateModel,
      liquidityExchangePrice: sEx, tokenExchangePrice: 1_070_000_000_000n, lastUpdateTimestamp: nowSeconds - 60n, tokenReservesLiquidity: m.tokenReserve, supplyPositionOnLiquidity: m.supplyPosition }));
    put(m.supplyPosition, JL.liquidity, encodeMockedUserSupplyPosition({ protocol: m.lending, mint, amount: earnSupplyRaw, withdrawalLimit: earnSupplyRaw / 2n, lastUpdate: nowSeconds - 3600n,
      expandPct: 2500, expandDuration: 21_600, baseWithdrawalLimit: 0n }));
    put(m.rewardsRateModel, JL.rewardsRateModel, encodeMockedRewardsRateModel({ mint, startTvl: 0n, duration: m.asset.symbol === 'USDC' ? 15_811_200n : 0n,
      startTime: m.asset.symbol === 'USDC' ? nowSeconds - 86_400n : 0n, yearlyReward: m.asset.symbol === 'USDC' ? 1_196_721_311_475n : 0n }));
    put(m.liquidityVault, S.token, encodeMockedTokenAccount(mint, liquidity, (supplyRaw - borrowRaw) * sEx / E12));
    put(jupiterLendPda.userClaim(jupiterLendPda.lendingAdmin(), mint), JL.liquidity, withDisc('e48ec3b5e49320d1', 80));
  }
  for (const m of JUPITER_LEND_MAINNET.markets.filter((x): x is JupiterVaultMarket => x.product === 'JUPITER_VAULT')) {
    const id = m.vaultId, oracle = label(`oracle-${id}`), table = label(`lookup-table-${id}`), c = m.collateral.mint, d = m.debt.mint;
    put(m.vaultConfig, JL.vaults, encodeMockedVaultConfig({ vaultId: id, supplyRateMagnifier: 0, borrowRateMagnifier: 0, collateralFactor: 800, liquidationThreshold: 850,
      liquidationMaxLimit: 900, withdrawGap: 50, liquidationPenalty: 100, borrowFee: 0, vaultType: 0, oracle, liquidityProgram: JL.liquidity, oracleProgram: JL.oracle,
      supplyToken: c, borrowToken: d }));
    const supplyReserve = decodeJupiterTokenReserve(store.get(jupiterLendPda.tokenReserve(c))!.data), borrowReserve = decodeJupiterTokenReserve(store.get(jupiterLendPda.tokenReserve(d))!.data);
    put(jupiterLendPda.vaultState(id), JL.vaults, encodeMockedVaultState({ vaultId: id, branchLiquidated: false, topmostTick: 2700, currentBranchId: 10, totalBranchId: 10,
      totalSupply: 10n ** 15n, totalBorrow: 6n * 10n ** 16n, totalPositions: 1000, absorbedDebtAmount: 0n, absorbedColAmount: 0n, absorbedDustDebt: 0n,
      liquiditySupplyExchangePrice: supplyReserve.supplyExchangePrice, liquidityBorrowExchangePrice: borrowReserve.borrowExchangePrice, vaultSupplyExchangePrice: 1_072_000_000_000n,
      vaultBorrowExchangePrice: 1_068_000_000_000n, nextPositionId: 1001, lastUpdateTimestamp: nowSeconds - 60n }));
    put(jupiterLendPda.vaultMetadata(id), JL.vaults, encodeMockedVaultMetadata(id, table, m.collateral.decimals, m.debt.decimals));
    put(oracle, JL.oracle, encodeMockedOracle(66, [label(`oracle-source-${id}`)]));
    put(jupiterLendPda.branch(id, 10), JL.vaults, encodeMockedBranch(id, 10));
    put(jupiterLendPda.userSupplyPosition(c, m.vaultConfig), JL.liquidity, encodeMockedUserSupplyPosition({ protocol: m.vaultConfig, mint: c, amount: 10n ** 15n,
      withdrawalLimit: 7n * 10n ** 14n, lastUpdate: nowSeconds - 3600n, expandPct: 2500, expandDuration: 21_600, baseWithdrawalLimit: 0n }));
    put(jupiterLendPda.userBorrowPosition(d, m.vaultConfig), JL.liquidity, encodeMockedUserBorrowPosition({ protocol: m.vaultConfig, mint: d, amount: 6n * 10n ** 13n,
      debtCeiling: 8n * 10n ** 13n, lastUpdate: nowSeconds - 3600n, expandPct: 2500, expandDuration: 21_600, baseDebtCeiling: 2n * 10n ** 13n, maxDebtCeiling: 3n * 10n ** 14n }));
    store.set(table, { lamports: 1_000_000n, owner: S.addressLookupTable, executable: false, data: encodeMockedLookupTable(vaultStatics(m)) });
  }
  return store;
}
/** The vault's deterministic accounts a lookup table holds (like the real vault ALT). */
function vaultStatics(m: JupiterVaultMarket): string[] {
  const c = m.collateral.mint, d = m.debt.mint, liquidity = jupiterLendPda.liquidity();
  return [m.vaultConfig, jupiterLendPda.vaultState(m.vaultId), c, d, jupiterLendPda.tokenReserve(c), jupiterLendPda.tokenReserve(d), jupiterLendPda.userSupplyPosition(c, m.vaultConfig),
    jupiterLendPda.userBorrowPosition(d, m.vaultConfig), jupiterLendPda.rateModel(c), jupiterLendPda.rateModel(d), associatedTokenAddress(liquidity, c, S.token, S.associatedToken),
    associatedTokenAddress(liquidity, d, S.token, S.associatedToken), liquidity, JL.liquidity, JL.oracle, JL.vaults, S.token, S.associatedToken, S.system, S.instructions,
    jupiterLendPda.vaultAdmin(), jupiterLendPda.tick(m.vaultId, JUPITER_LEND_TICKS.min), ...Array.from({ length: 16 }, (_, i) => jupiterLendPda.tickHasDebt(m.vaultId, i))];
}

// ---------------------------------------------------------------------------------------------------------------- chain
type Landed = { signature: string; slot: number; height: number; bytes: string; err: unknown; fee: bigint; keys: string[]; loaded: { writable: string[]; readonly: string[] };
  pre: bigint[]; post: bigint[]; preTokens: unknown[]; postTokens: unknown[]; logs: string[]; units: number; finalizedAt: number };
type Exec = { err: unknown; fee: bigint; units: number; returnData: { programId: string; data: Uint8Array } | null; logs: string[] };
class ProgramError extends Error { constructor(readonly custom: unknown) { super('program'); } }
export function createMockedJupiterLendChain(options: MockedJupiterLendOptions = {}) {
  const profile = JUPITER_LEND_MAINNET;
  const state = { slot: 475_300_000, blockHeight: 453_000_000, now: BigInt(options.nowSeconds ?? 1_795_930_000), store: new Map() as Store, transactions: new Map<string, Landed>(),
    sent: [] as string[], apiCalls: [] as { path: string; body: Readonly<Record<string, unknown>> }[], simulations: 0 };
  if (options.seed) {
    for (const [k, a] of Object.entries(options.seed)) if (!a.missing) state.store.set(k, { lamports: BigInt(a.lamports), owner: a.owner, data: fromBase64(a.data, 1_000_000), executable: Boolean(a.executable) });
    // Accounts the snapshot did not need to capture: placeholders owned by their programs (never read by FloFi's adapter).
    for (const m of profile.markets.filter((x): x is JupiterVaultMarket => x.product === 'JUPITER_VAULT')) {
      const minTick = jupiterLendPda.tick(m.vaultId, JUPITER_LEND_TICKS.min);
      if (!state.store.has(minTick)) state.store.set(minTick, { lamports: RENT(40), owner: JL.vaults, data: encodeMockedTick(m.vaultId, JUPITER_LEND_TICKS.min), executable: false });
    }
  } else state.store = syntheticStore(state.now);
  for (const program of [JL.liquidity, JL.lending, JL.vaults, JL.oracle, JL.rewardsRateModel, S.token, S.associatedToken, S.system, S.computeBudget, S.metadata])
    state.store.set(program, { lamports: 1_141_440n, owner: 'BPFLoaderUpgradeab1e11111111111111111111111', data: new Uint8Array(36), executable: true });
  state.store.set(JUPITER_LEND_READ_SIMULATION_PAYER, { lamports: 1_000_000_000n, owner: S.system, data: new Uint8Array(), executable: false });
  const minimumBorrowing = (decimals: number) => options.minimumBorrowing ?? 10n ** BigInt(decimals);
  const blockhash = (height: number) => base58Encode(sha256(new TextEncoder().encode('jupiter-lend-blockhash:' + height)));
  const issued = new Map<string, number>();
  const clone = (s: Store): Store => new Map([...s].map(([k, a]) => [k, { ...a, data: a.data.slice() }]));
  const ata = (owner: string, mint: string) => associatedTokenAddress(owner, mint, S.token, S.associatedToken);
  const vaults = profile.markets.filter((x): x is JupiterVaultMarket => x.product === 'JUPITER_VAULT');
  const priceOf = (oracle: string) => options.oraclePrices?.[oracle] ?? DEFAULT_PRICE;

  // ---------------------------------------------------------------- test setup helpers
  function fundWallet(owner: string, lamports: bigint) { state.store.set(owner, { lamports, owner: S.system, data: new Uint8Array(), executable: false }); }
  function fundToken(owner: string, mint: string, amount: bigint, at = ata(owner, mint)) {
    const lamports = mint === WSOL ? RENT(165) + amount : RENT(165);
    state.store.set(at, { lamports, owner: S.token, data: encodeMockedTokenAccount(mint, owner, amount), executable: false });
    return at;
  }
  /** A vault position held by `holder` (default the owner, in its ATA), with native collateral and debt at the current exchange prices. */
  function createPosition(owner: string, vaultId: number, input: { collateral: bigint; debt?: bigint; liquidated?: boolean; holderAccount?: string; nftId?: number;
    /** Metaplex metadata like every later mainnet position (default); false like the early ones (vault 1 nft 1/7, vault 2 nft 1 have none). */
    metadata?: boolean } ) {
    const m = vaults.find(x => x.vaultId === vaultId) ?? (() => { throw new Error('MOCK_VAULT_UNKNOWN'); })();
    const s = vaultContext(state.store, m), nftId = input.nftId ?? s.state.nextPositionId;
    const sScale = 10n ** BigInt(9 - m.collateral.decimals), bScale = 10n ** BigInt(9 - m.debt.decimals);
    const colRaw = input.collateral * sScale * E12 / s.prices.vaultSupplyExchangePrice, netDebtRaw = (input.debt ?? 0n) * bScale * E12 / s.prices.vaultBorrowExchangePrice;
    const mint = jupiterLendPda.positionMint(vaultId, nftId), position = jupiterLendPda.position(vaultId, nftId);
    let tick: number = JUPITER_LEND_TICKS.init, dust = 0n, tickId = 0;
    if (netDebtRaw > 0n) {
      tick = jupiterFinalTick(colRaw, netDebtRaw); dust = (jupiterRatioAtTick(tick) * colRaw >> 48n) - netDebtRaw;
      const tickKey = jupiterLendPda.tick(vaultId, tick), existing = state.store.get(tickKey);
      const totalIds = existing ? decodeJupiterTick(existing.data).totalIds : 0;
      tickId = totalIds;
      state.store.set(tickKey, { lamports: RENT(40), owner: JL.vaults, executable: false, data: encodeMockedTick(vaultId, tick, input.liquidated ? totalIds + 1 : totalIds, Boolean(input.liquidated)) });
    }
    state.store.set(position, { lamports: RENT(71), owner: JL.vaults, executable: false, data: encodeMockedPosition({ vaultId, nftId, positionMint: mint, isSupplyOnly: netDebtRaw === 0n,
      tick, tickId, supplyAmount: colRaw, dustDebtAmount: dust }) });
    state.store.set(mint, { lamports: RENT(82), owner: S.token, executable: false, data: encodeMockedMint(0, 1n) });
    if (input.metadata !== false) state.store.set(jupiterLendPda.metadata(mint), { lamports: RENT(METAPLEX_METADATA_SIZE), owner: S.metadata, executable: false,
      data: encodeMockedPositionMetadata(vaultId, mint) });
    const holder = input.holderAccount ?? ata(owner, mint);
    state.store.set(holder, { lamports: RENT(165), owner: S.token, executable: false, data: encodeMockedTokenAccount(mint, owner, 1n) });
    if (input.nftId === undefined) writeVaultState(state.store, m, { ...s.state, nextPositionId: nftId + 1, totalPositions: s.state.totalPositions + 1 });
    return { position, positionMint: mint, nftId, tokenAccount: holder };
  }

  // ---------------------------------------------------------------- program context
  function vaultContext(store: Store, m: JupiterVaultMarket) {
    const config = decodeJupiterVaultConfig(store.get(m.vaultConfig)!.data), vstate = decodeJupiterVaultState(store.get(jupiterLendPda.vaultState(m.vaultId))!.data);
    const supplyReserve = decodeJupiterTokenReserve(store.get(jupiterLendPda.tokenReserve(config.supplyToken))!.data);
    const borrowReserve = decodeJupiterTokenReserve(store.get(jupiterLendPda.tokenReserve(config.borrowToken))!.data);
    return { config, state: vstate, supplyReserve, borrowReserve, prices: jupiterVaultExchangePrices(config, vstate, supplyReserve, borrowReserve, state.now),
      metadata: decodeJupiterVaultMetadata(store.get(jupiterLendPda.vaultMetadata(m.vaultId))!.data) };
  }
  function writeVaultState(store: Store, m: JupiterVaultMarket, value: JupiterVaultState) { store.get(jupiterLendPda.vaultState(m.vaultId))!.data = encodeMockedVaultState(value); }
  /** Accrue a reserve to now, write it back and return its prices. */
  function accrueReserve(store: Store, reserveKey: string) {
    const a = store.get(reserveKey)!, r = decodeJupiterTokenReserve(a.data), p = jupiterLiquidityExchangePrices(r, state.now);
    w64(a.data, 86, p.supplyExchangePrice); w64(a.data, 94, p.borrowExchangePrice); w64(a.data, 78, state.now);
    return p;
  }
  function adjustReserve(store: Store, reserveKey: string, supplyRaw: bigint, borrowRaw: bigint) {
    const d = store.get(reserveKey)!.data, r = decodeJupiterTokenReserve(d);
    w64(d, 104, r.totalSupplyWithInterest + supplyRaw); w64(d, 120, r.totalBorrowWithInterest + borrowRaw);
  }
  function adjustUserPosition(store: Store, key: string, raw: bigint) { const d = store.get(key)!.data, amount = readU64(d, 73); w64(d, 73, amount + raw); }
  const fault = (index: number, code: number): never => { throw new ProgramError({ InstructionError: [index, { Custom: code }] }); };
  function token(store: Store, key: string) {
    const a = store.get(key);
    if (!a || a.owner !== S.token || a.data.length !== 165) return null;
    return { account: a, mint: base58Encode(a.data.slice(0, 32)), owner: base58Encode(a.data.slice(32, 64)), amount: readU64(a.data, 64) };
  }
  function move(store: Store, from: string, to: string, amount: bigint, index: number, signer?: string) {
    const f = token(store, from), t = token(store, to);
    if (!f || !t || f.mint !== t.mint) fault(index, ERR.invalidAccount);
    if (signer !== undefined && f!.owner !== signer) fault(index, ERR.notOwner);
    if (f!.amount < amount) fault(index, ERR.insufficientFunds);
    w64(f!.account.data, 64, f!.amount - amount); w64(t!.account.data, 64, t!.amount + amount);
    if (f!.mint === WSOL) { f!.account.lamports -= amount; t!.account.lamports += amount; }
  }
  /**
   * Anchor `init` / the ATA program / Metaplex: create the account, or for a pre-funded System address with no data (anyone can send lamports to a
   * derivable address) transfer only the shortfall to the rent-exempt minimum, keep its lamports, then allocate and assign.
   */
  function createAccount(store: Store, payer: string, key: string, owner: string, data: Uint8Array, index: number) {
    const existing = store.get(key);
    if (existing && (existing.owner !== S.system || existing.data.length || existing.executable)) fault(index, ERR.accountExists);
    const p = store.get(payer)!, rent = RENT(data.length), prior = existing?.lamports ?? 0n, shortfall = prior >= rent ? 0n : rent - prior;
    if (p.lamports < shortfall) fault(index, ERR.insufficientFunds);
    p.lamports -= shortfall; store.set(key, { lamports: prior + shortfall, owner, data, executable: false });
  }
  /** What the official builder's `program.account.<type>.fetch` sees: a System-owned, data-less (pre-funded) address is no account. */
  const programAccount = (store: Store, key: string) => { const a = store.get(key); return a && !(a.owner === S.system && a.data.length === 0) ? a : undefined; };

  // ---------------------------------------------------------------- Earn
  function earn(store: Store, ix: SolanaInstruction, index: number): { units: number; returned: Uint8Array } {
    const disc = Buffer.from(ix.data.slice(0, 8)).toString('hex'), a = (i: number) => ix.accounts[i]?.pubkey ?? fault(index, ERR.invalidAccount);
    const deposit = disc === JL.instructions.deposit;
    if (!deposit && disc !== JL.instructions.withdraw && disc !== JL.instructions.redeem || ix.data.length !== 16) fault(index, ERR.invalidAccount);
    if (ix.accounts.length !== (deposit ? 17 : 18) || !ix.accounts[0]!.isSigner) fault(index, ERR.invalidAccount);
    const signer = a(0), lendingKey = a(deposit ? 5 : 4), lending = decodeJupiterLending(store.get(lendingKey)?.data ?? fault(index, ERR.invalidAccount));
    const mintKey = a(deposit ? 3 : 5), fMint = a(6), reserveKey = a(7), supplyKey = a(8), vaultKey = a(10), rrmKey = a(deposit ? 13 : 14);
    if (store.get(lendingKey)!.owner !== JL.lending || mintKey !== lending.mint || fMint !== lending.fTokenMint || reserveKey !== lending.tokenReservesLiquidity ||
        supplyKey !== lending.supplyPositionOnLiquidity || rrmKey !== lending.rewardsRateModel || a(deposit ? 4 : 3) !== jupiterLendPda.lendingAdmin() ||
        a(deposit ? 11 : 12) !== jupiterLendPda.liquidity() || !deposit && a(11) !== jupiterLendPda.userClaim(jupiterLendPda.lendingAdmin(), lending.mint)) fault(index, ERR.invalidAccount);
    const reserve = decodeJupiterTokenReserve(store.get(reserveKey)!.data);
    if (vaultKey !== reserve.vault) fault(index, ERR.invalidAccount);
    const liquidity = accrueReserve(store, reserveKey), fMintAccount = store.get(fMint)!, fSupply = readU64(fMintAccount.data, 36);
    const price = jupiterEarnExchangePrice(lending, decodeJupiterRewardsRateModel(store.get(rrmKey)!.data), fSupply, liquidity.supplyExchangePrice, state.now);
    const ld = store.get(lendingKey)!.data; w64(ld, 107, liquidity.supplyExchangePrice); w64(ld, 115, price); w64(ld, 123, state.now);
    const value = readU64(ix.data, 8), supplyPosition = decodeJupiterUserSupplyPosition(store.get(supplyKey)!.data);
    if (deposit) {
      const shares = value * E12 / price;
      if (shares === 0n) fault(index, ERR.depositInsignificant);
      const recipient = token(store, a(2)), from = token(store, a(1));
      if (!recipient || recipient.mint !== fMint || !from || from.owner !== signer || from.mint !== lending.mint) fault(index, ERR.invalidAccount);
      move(store, a(1), vaultKey, value, index, signer);
      w64(recipient!.account.data, 64, recipient!.amount + shares); w64(fMintAccount.data, 36, fSupply + shares);
      const raw = value * E12 / liquidity.supplyExchangePrice; adjustReserve(store, reserveKey, raw, 0n); adjustUserPosition(store, supplyKey, raw);
      return { units: 49_000, returned: Uint8Array.from(u64Bytes(shares)) };
    }
    const shares = disc === JL.instructions.redeem ? value : (value * E12 + price - 1n) / price, assets = disc === JL.instructions.redeem ? value * price / E12 : value;
    const owner = token(store, a(1)), recipient = token(store, a(2));
    if (!owner || owner.mint !== fMint || owner.owner !== signer || !recipient || recipient.mint !== lending.mint) fault(index, ERR.invalidAccount);
    if (owner!.amount < shares) fault(index, ERR.sharesInsufficient);
    const vault = token(store, vaultKey)!;
    if (assets > jupiterWithdrawable(supplyPosition, liquidity.supplyExchangePrice, vault.amount, state.now)) fault(index, ERR.withdrawLimit);
    w64(owner!.account.data, 64, owner!.amount - shares); w64(fMintAccount.data, 36, fSupply - shares);
    move(store, vaultKey, a(2), assets, index);
    const raw = (assets * E12 + liquidity.supplyExchangePrice - 1n) / liquidity.supplyExchangePrice; adjustReserve(store, reserveKey, -raw, 0n); adjustUserPosition(store, supplyKey, -raw);
    return { units: 52_000, returned: Uint8Array.from(u64Bytes(shares)) };
  }

  // ---------------------------------------------------------------- vaults
  type FinalPosition = { colRaw: bigint; netDebtRaw: bigint; colIn: bigint; colOut: bigint; debtIn: bigint; debtOut: bigint; finalTick: number };
  /** The vault's operate arithmetic (native amounts scaled to 9 decimals, +1 rounding on deposit/payback unless EXACT), shared by the program and the API loopback. */
  function finalPosition(m: JupiterVaultMarket, ctx: ReturnType<typeof vaultContext>, position: { supplyAmount: bigint; isSupplyOnly: boolean; tick: number; dustDebtAmount: bigint } | null,
    newCol: bigint, newDebt: bigint): FinalPosition {
    const sScale = 10n ** BigInt(9 - m.collateral.decimals), bScale = 10n ** BigInt(9 - m.debt.decimals), vS = ctx.prices.vaultSupplyExchangePrice, vB = ctx.prices.vaultBorrowExchangePrice;
    const current = position ? jupiterPositionAmounts(position, ctx.prices, m.collateral.decimals, m.debt.decimals) : null;
    let colRaw = current?.colRaw ?? 0n, netDebtRaw = current?.netDebtRaw ?? 0n, colIn = 0n, colOut = 0n, debtIn = 0n, debtOut = 0n;
    const up = (options.operateRounding ?? 'UP') === 'UP' ? 1n : 0n;
    if (newCol > 0n) { colIn = newCol + up; colRaw += newCol * sScale * E12 / vS; }
    else if (newCol === JUPITER_LEND_I128_MIN) { colOut = colRaw * vS / E12 / sScale; colRaw = 0n; }
    else if (newCol < 0n) { colOut = -newCol; const raw = (colOut * sScale * E12 + vS - 1n) / vS; colRaw = colRaw >= raw ? colRaw - raw : -1n; }
    if (newDebt > 0n) { debtOut = newDebt; netDebtRaw += (newDebt * bScale * E12 + vB - 1n) / vB; }
    else if (newDebt === JUPITER_LEND_I128_MIN) { debtIn = (netDebtRaw * vB + E12 * bScale - 1n) / (E12 * bScale) + 1n; netDebtRaw = 0n; }
    else if (newDebt < 0n) { debtIn = -newDebt + up; const raw = -newDebt * bScale * E12 / vB; netDebtRaw = netDebtRaw > raw ? netDebtRaw - raw : 0n; }
    return { colRaw, netDebtRaw, colIn, colOut, debtIn, debtOut, finalTick: colRaw > 0n ? jupiterFinalTick(colRaw, netDebtRaw) : JUPITER_LEND_TICKS.min };
  }
  function vaultProgram(store: Store, ix: SolanaInstruction, index: number): { units: number; returned: Uint8Array | null } {
    const disc = Buffer.from(ix.data.slice(0, 8)).toString('hex'), I = JL.instructions, a = (i: number) => ix.accounts[i]?.pubkey ?? fault(index, ERR.invalidAccount);
    const vaultOf = (id: number) => vaults.find(x => x.vaultId === id) ?? fault(index, ERR.invalidAccount);
    if (!ix.accounts[0]?.isSigner) fault(index, ERR.invalidAccount);
    const signer = a(0);
    if (disc === I.initPosition) {
      const m = vaultOf(dv(ix.data).getUint16(8, true)), nftId = dv(ix.data).getUint32(10, true), ctx = vaultContext(store, m);
      if (nftId !== ctx.state.nextPositionId) fault(index, ERR.invalidNextPositionId);
      const position = jupiterLendPda.position(m.vaultId, nftId), mint = jupiterLendPda.positionMint(m.vaultId, nftId), nft = ata(signer, mint);
      if (a(2) !== jupiterLendPda.vaultState(m.vaultId) || a(3) !== position || a(4) !== mint || a(5) !== nft || a(6) !== jupiterLendPda.metadata(mint)) fault(index, ERR.invalidAccount);
      createAccount(store, signer, position, JL.vaults, encodeMockedPosition({ vaultId: m.vaultId, nftId, positionMint: mint, isSupplyOnly: true, tick: JUPITER_LEND_TICKS.init,
        tickId: 0, supplyAmount: 0n, dustDebtAmount: 0n }), index);
      createAccount(store, signer, mint, S.token, encodeMockedMint(0, 1n), index);
      createAccount(store, signer, nft, S.token, encodeMockedTokenAccount(mint, signer, 1n), index);
      createAccount(store, signer, jupiterLendPda.metadata(mint), S.metadata, encodeMockedPositionMetadata(m.vaultId, mint), index);
      writeVaultState(store, m, { ...ctx.state, nextPositionId: nftId + 1, totalPositions: ctx.state.totalPositions + 1 });
      return { units: 92_700, returned: null };
    }
    if (disc === I.initTick || disc === I.initBranch || disc === I.initTickIdLiquidation) {
      const m = vaultOf(dv(ix.data).getUint16(8, true));
      if (disc === I.initTick) { const tick = dv(ix.data).getInt32(10, true);
        if (a(2) !== jupiterLendPda.tick(m.vaultId, tick)) fault(index, ERR.invalidAccount);
        createAccount(store, signer, a(2), JL.vaults, encodeMockedTick(m.vaultId, tick), index); }
      else if (disc === I.initBranch) { const branchId = dv(ix.data).getUint32(10, true);
        if (a(2) !== jupiterLendPda.branch(m.vaultId, branchId)) fault(index, ERR.invalidAccount);
        createAccount(store, signer, a(2), JL.vaults, encodeMockedBranch(m.vaultId, branchId), index); }
      else { const tick = dv(ix.data).getInt32(10, true), totalIds = dv(ix.data).getUint32(14, true);
        if (a(2) !== jupiterLendPda.tickIdLiquidation(m.vaultId, tick, totalIds)) fault(index, ERR.invalidAccount);
        const data = withDisc(V.tickIdLiquidation.discriminator, V.tickIdLiquidation.size); w16(data, 8, m.vaultId); wi32(data, 10, tick); w32(data, 14, Math.floor((totalIds + 2) / 3));
        createAccount(store, signer, a(2), JL.vaults, data, index); }
      return { units: 15_000, returned: null };
    }
    if (disc !== I.operate || ix.data.length !== 49) fault(index, ERR.invalidAccount);
    const configAccount = store.get(a(6));
    if (!configAccount || configAccount.owner !== JL.vaults) fault(index, ERR.invalidAccount);
    const m = vaultOf(decodeJupiterVaultConfig(configAccount!.data).vaultId), ctx = vaultContext(store, m), id = m.vaultId;
    const newCol = readI128(ix.data, 8), newDebt = readI128(ix.data, 24), [n0, n1] = [ix.data[46]!, ix.data[47]!];
    if (a(6) !== m.vaultConfig || a(7) !== jupiterLendPda.vaultState(id) || a(8) !== ctx.config.supplyToken || a(9) !== ctx.config.borrowToken) fault(index, ERR.invalidAccount);
    const oracle = decodeJupiterOracle(store.get(ctx.config.oracle)!.data);
    if (a(10) !== ctx.config.oracle || n0 !== oracle.sources.length || oracle.sources.some((s, i) => a(35 + i) !== s.source)) fault(index, ERR.oracleMismatch);
    const positionKey = a(11), positionAccount = store.get(positionKey);
    if (!positionAccount || positionAccount.owner !== JL.vaults) fault(index, ERR.invalidAccount);
    const position = decodeJupiterPosition(positionAccount!.data);
    if (position.vaultId !== id || jupiterLendPda.position(id, position.nftId) !== positionKey) fault(index, ERR.invalidAccount);
    const nft = token(store, a(12));
    if ((newCol < 0n || newDebt > 0n) && (!nft || nft.owner !== signer || nft.mint !== position.positionMint || nft.amount !== 1n)) fault(index, ERR.notOwner);
    const liquidity = jupiterLendPda.liquidity(), supplyVault = associatedTokenAddress(liquidity, m.collateral.mint, S.token, S.associatedToken);
    const borrowVault = associatedTokenAddress(liquidity, m.debt.mint, S.token, S.associatedToken);
    if (a(1) !== ata(signer, m.collateral.mint) || a(2) !== ata(signer, m.debt.mint) || !token(store, a(1)) || !token(store, a(2)) || a(24) !== supplyVault || a(25) !== borrowVault ||
        a(18) !== jupiterLendPda.tokenReserve(m.collateral.mint) || a(19) !== jupiterLendPda.tokenReserve(m.debt.mint) || a(28) !== liquidity) fault(index, ERR.invalidAccount);
    const currentTick = isSupplyOnlyTick(position.tick, position.isSupplyOnly) ? JUPITER_LEND_TICKS.min : position.tick;
    if (a(13) !== jupiterLendPda.tick(id, currentTick) || a(17) !== jupiterLendPda.branch(id, ctx.state.branchLiquidated ? ctx.state.totalBranchId + 1 : ctx.state.currentBranchId))
      fault(index, ERR.invalidAccount);
    void n1;
    const result = finalPosition(m, ctx, position, newCol, newDebt);
    if (result.colRaw < 0n) fault(index, ERR.withdrawTooMuch);
    const debtNative = result.netDebtRaw * ctx.prices.vaultBorrowExchangePrice / E12 / 10n ** BigInt(9 - m.debt.decimals);
    const colNative = result.colRaw * ctx.prices.vaultSupplyExchangePrice / E12 / 10n ** BigInt(9 - m.collateral.decimals);
    if ((newCol < 0n || newDebt > 0n) && result.netDebtRaw > 0n) {
      const ratio = jupiterDebtRatioBps(colNative, debtNative, m.collateral.decimals, m.debt.decimals, priceOf(ctx.config.oracle));
      if (ratio === null || ratio > ctx.config.collateralFactor * 10) fault(index, ERR.aboveCollateralFactor);
    }
    if (debtNative > 0n && debtNative < minimumBorrowing(m.debt.decimals)) fault(index, ERR.debtTooLow);
    const supplyPrices = accrueReserve(store, jupiterLendPda.tokenReserve(m.collateral.mint)), borrowPrices = accrueReserve(store, jupiterLendPda.tokenReserve(m.debt.mint));
    const supplyPositionKey = jupiterLendPda.userSupplyPosition(m.collateral.mint, m.vaultConfig), borrowPositionKey = jupiterLendPda.userBorrowPosition(m.debt.mint, m.vaultConfig);
    if (result.debtOut > jupiterVaultBorrowable(decodeJupiterUserBorrowPosition(store.get(borrowPositionKey)!.data), ctx.borrowReserve, borrowPrices, token(store, borrowVault)!.amount, state.now))
      fault(index, ERR.borrowLimit);
    if (result.colOut > jupiterVaultWithdrawable(decodeJupiterUserSupplyPosition(store.get(supplyPositionKey)!.data), ctx.config, supplyPrices.supplyExchangePrice,
      token(store, supplyVault)!.amount, state.now)) fault(index, ERR.withdrawLimit);
    // Token movements: deposit and payback round up by one base unit; payouts go to the signer's accounts (recipient optionals are None).
    if (result.colIn) move(store, a(1), supplyVault, result.colIn, index, signer);
    if (result.colOut) move(store, supplyVault, a(1), result.colOut, index);
    if (result.debtIn) move(store, a(2), borrowVault, result.debtIn, index, signer);
    if (result.debtOut) move(store, borrowVault, a(2), result.debtOut, index);
    const sRaw = (result.colIn - result.colOut) * E12 / supplyPrices.supplyExchangePrice;
    const bRaw = (result.debtOut - result.debtIn) * E12 / borrowPrices.borrowExchangePrice;
    adjustReserve(store, jupiterLendPda.tokenReserve(m.collateral.mint), sRaw, 0n); adjustUserPosition(store, supplyPositionKey, sRaw);
    adjustReserve(store, jupiterLendPda.tokenReserve(m.debt.mint), 0n, bRaw); adjustUserPosition(store, borrowPositionKey, bRaw);
    // The final tick account must be the one the program derives, and initialized when it carries debt.
    const finalTick = result.netDebtRaw > 0n ? result.finalTick : JUPITER_LEND_TICKS.min, finalTickKey = jupiterLendPda.tick(id, finalTick), finalTickAccount = store.get(finalTickKey);
    if (a(14) !== finalTickKey || result.netDebtRaw > 0n && !finalTickAccount) fault(index, ERR.tickNotInitialized);
    const totalIds = finalTickAccount ? decodeJupiterTick(finalTickAccount.data).totalIds : 0;
    if (a(16) !== jupiterLendPda.tickIdLiquidation(id, finalTick, totalIds)) fault(index, ERR.invalidAccount);
    const dust = result.netDebtRaw > 0n ? (jupiterRatioAtTick(finalTick) * result.colRaw >> 48n) - result.netDebtRaw : 0n;
    // Like the program: a position left without debt is INIT-tick supply-only but keeps its stored tick_id (mainnet vault 2 nft 1: INIT, tick_id 1).
    const written = { isSupplyOnly: result.netDebtRaw === 0n, tick: result.netDebtRaw > 0n ? finalTick : JUPITER_LEND_TICKS.init,
      tickId: result.netDebtRaw > 0n ? totalIds : position.tickId, supplyAmount: result.colRaw, dustDebtAmount: dust < 0n ? 0n : dust };
    options.tamperPostPosition?.(written, { newCol, newDebt });
    positionAccount!.data = encodeMockedPosition({ vaultId: id, nftId: position.nftId, positionMint: position.positionMint, ...written });
    const before = jupiterPositionAmounts(position, ctx.prices, m.collateral.decimals, m.debt.decimals);
    const fresh = decodeJupiterVaultState(store.get(jupiterLendPda.vaultState(id))!.data);
    // Like the program on mainnet-beta (2026-11-29: VaultState's prices and timestamp unchanged by operate, two hours old): operate prices the position in
    // memory and stores only the vault totals, never the vault exchange prices (`storeVaultPrices` restores the old synthetic behaviour for tests).
    writeVaultState(store, m, { ...fresh, totalSupply: fresh.totalSupply + result.colRaw - before.colRaw, totalBorrow: fresh.totalBorrow + result.netDebtRaw - before.netDebtRaw,
      ...options.storeVaultPrices ? { liquiditySupplyExchangePrice: ctx.prices.liquiditySupplyExchangePrice, liquidityBorrowExchangePrice: ctx.prices.liquidityBorrowExchangePrice,
        vaultSupplyExchangePrice: ctx.prices.vaultSupplyExchangePrice, vaultBorrowExchangePrice: ctx.prices.vaultBorrowExchangePrice, lastUpdateTimestamp: state.now } : {} });
    return { units: 152_000, returned: Uint8Array.from([...u32Bytes(position.nftId), ...i128Bytes(result.colIn - result.colOut), ...i128Bytes(result.debtOut - result.debtIn)]) };
  }
  const isSupplyOnlyTick = (tick: number, supplyOnly: boolean) => supplyOnly || tick === JUPITER_LEND_TICKS.init;
  function oracleProgram(store: Store, ix: SolanaInstruction, index: number): { units: number; returned: Uint8Array } {
    if (Buffer.from(ix.data.slice(0, 8)).toString('hex') !== JL.instructions.getExchangeRateOperate || ix.data.length !== 10) fault(index, ERR.invalidAccount);
    const key = ix.accounts[0]?.pubkey ?? fault(index, ERR.invalidAccount), account = store.get(key);
    if (!account || account.owner !== JL.oracle) fault(index, ERR.oracleMismatch);
    const oracle = decodeJupiterOracle(account!.data);
    if (dv(ix.data).getUint16(8, true) !== oracle.nonce) fault(index, ERR.oracleNonce);
    if (ix.accounts.length !== 1 + oracle.sources.length || oracle.sources.some((s, i) => ix.accounts[1 + i]!.pubkey !== s.source)) fault(index, ERR.oracleMismatch);
    const price = new Uint8Array(16); w128(price, 0, priceOf(key));
    let end = 16; while (end > 0 && price[end - 1] === 0) end--;
    return { units: 8_000, returned: price.slice(0, end) };
  }

  // ---------------------------------------------------------------- runtime
  function execute(store: Store, instructions: SolanaInstruction[], payer: string, signers: number, chargeFee = true): Exec {
    let limit = 200_000, price = 0n;
    for (const i of instructions) if (i.programId === S.computeBudget) { if (i.data[0] === 2) limit = dv(i.data).getUint32(1, true); if (i.data[0] === 3) price = readU64(i.data, 1); }
    const fee = 5000n * BigInt(signers) + (BigInt(limit) * price + 999_999n) / 1_000_000n, logs: string[] = [];
    const payerAccount = store.get(payer);
    if (!payerAccount) return { err: 'AccountNotFound', fee, units: 0, returnData: null, logs };
    if (payerAccount.lamports < fee) return { err: 'InsufficientFundsForFee', fee, units: 0, returnData: null, logs };
    if (chargeFee) payerAccount.lamports -= fee;
    let units = 0, returnData: Exec['returnData'] = null;
    try {
      instructions.forEach((ix, index) => {
        const a = (n: number) => ix.accounts[n]?.pubkey ?? fault(index, ERR.invalidAccount);
        logs.push(`Program ${ix.programId} invoke [1]`);
        if (ix.programId === S.computeBudget) { units += 150; return; }
        if (ix.programId === S.system) {
          if (ix.data.length !== 12 || dv(ix.data).getUint32(0, true) !== 2 || !ix.accounts[0]?.isSigner) fault(index, ERR.invalidAccount);
          const n = readU64(ix.data, 4), from = store.get(a(0));
          if (!from || from.lamports < n) fault(index, ERR.insufficientFunds);
          from!.lamports -= n; const to = store.get(a(1)); if (to) to.lamports += n; else store.set(a(1), { lamports: n, owner: S.system, data: new Uint8Array(), executable: false });
          units += 150; return;
        }
        if (ix.programId === S.associatedToken) {
          const [payerKey, account, wallet, mint, , program] = [0, 1, 2, 3, 4, 5].map(a);
          if (ix.data.length > 1 || ix.data.length === 1 && ix.data[0] !== 1 || program !== S.token || associatedTokenAddress(wallet!, mint!, program!, S.associatedToken) !== account) fault(index, ERR.invalidAccount);
          const existing = token(store, account!);
          if (existing) { if (existing.owner !== wallet || existing.mint !== mint) fault(index, ERR.invalidAccount); units += 3_000; return; }
          if (programAccount(store, account!)) fault(index, ERR.invalidAccount);
          if (!store.get(mint!)) fault(index, ERR.invalidAccount);
          createAccount(store, payerKey!, account!, S.token, encodeMockedTokenAccount(mint!, wallet!, 0n), index);
          units += 22_000; return;
        }
        if (ix.programId === S.token) {
          const t = token(store, a(0)) ?? fault(index, ERR.invalidAccount);
          if (ix.data[0] === 17 && ix.data.length === 1) { if (t.mint !== WSOL) fault(index, ERR.invalidAccount); w64(t.account.data, 64, t.account.lamports - RENT(165)); units += 3_000; return; }
          if (ix.data[0] === 9 && ix.data.length === 1) {
            if (a(2) !== t.owner || !ix.accounts[2]!.isSigner || t.mint !== WSOL && t.amount !== 0n) fault(index, ERR.invalidAccount);
            const to = store.get(a(1)) ?? fault(index, ERR.invalidAccount); to.lamports += t.account.lamports; store.delete(a(0)); units += 3_000; return;
          }
          fault(index, ERR.invalidAccount);
        }
        if (ix.programId === JL.lending) { const r = earn(store, ix, index); units += r.units; returnData = { programId: JL.lending, data: r.returned }; return; }
        if (ix.programId === JL.vaults) { const r = vaultProgram(store, ix, index); units += r.units; if (r.returned) returnData = { programId: JL.vaults, data: r.returned }; return; }
        if (ix.programId === JL.oracle) { const r = oracleProgram(store, ix, index); units += r.units; returnData = options.oracleWithoutReturnData ? null : { programId: JL.oracle, data: r.returned }; return; }
        throw new ProgramError({ InstructionError: [index, 'UnsupportedProgramId'] });
      });
      if (units > limit) throw new ProgramError({ InstructionError: [Math.max(0, instructions.length - 1), 'ComputationalBudgetExceeded'] });
      // Rent rule: a System account with no data ends either empty or rent-exempt.
      for (const [k, v] of store) if (v.owner === S.system && v.data.length === 0 && v.lamports > 0n && v.lamports < RENT(0) && !v.executable)
        throw new ProgramError({ InsufficientFundsForRent: { account_index: k === payer ? 0 : 1 } });
    } catch (cause) {
      if (cause instanceof ProgramError) return { err: cause.custom, fee, units: Math.max(units, 1), returnData: null, logs: [...logs, 'Program failed: MOCKED'] };
      throw cause;
    }
    return { err: null, fee, units: Math.max(units, 1), returnData, logs: [...logs, 'Program log: MOCKED Jupiter Lend'] };
  }
  function tables(store: Store, message: ReturnType<typeof parseMessageV0>): LookupTables {
    return Object.fromEntries(message.lookups.map(l => { const a = store.get(l.table);
      if (!a || a.owner !== S.addressLookupTable) throw Object.assign(new Error('Address lookup table not found'), { rpc: -32602 });
      const addresses: string[] = []; for (let o = 56; o < a.data.length; o += 32) addresses.push(base58Encode(a.data.slice(o, o + 32)));
      return [l.table, addresses]; }));
  }
  function decode(txBase64: unknown) {
    const bytes = fromBase64(txBase64, 2048), { signatures, message } = parseTransaction(bytes), parsed = parseMessageV0(message), t = tables(state.store, parsed);
    return { bytes, signatures, message, parsed, tables: t, instructions: decompileMessageV0(parsed, t) };
  }
  function accountValue(store: Store, k: string) {
    const a = store.get(k);
    if (!a) return null;
    return { lamports: Number(a.lamports), owner: a.owner, data: [toBase64(a.data), 'base64'], executable: a.executable, rentEpoch: 0, space: a.data.length };
  }
  function tokenBalances(store: Store, keys: string[]) {
    return keys.flatMap((k, accountIndex) => { const t = token(store, k), mint = t ? store.get(t.mint) : null;
      return t ? [{ accountIndex, mint: t.mint, owner: t.owner, programId: S.token, uiTokenAmount: { amount: t.amount.toString(), decimals: mint?.data[44] ?? 0 } }] : []; });
  }
  const failing = (instructions: SolanaInstruction[]) => typeof options.failSimulation === 'function' ? options.failSimulation(instructions) : Boolean(options.failSimulation);
  function land(txBase64: string): string {
    const d = decode(txBase64), signature = base58Encode(d.signatures[0]!);
    if (state.transactions.has(signature)) return signature;
    if (d.signatures.length !== d.parsed.header[0] || d.signatures.some((sig, i) => !verifyEd25519(sig, d.message, d.parsed.staticKeys[i]!)))
      throw Object.assign(new Error('Transaction signature verification failure'), { rpc: -32003 });
    const valid = issued.get(d.parsed.blockhash);
    if (valid === undefined || state.blockHeight > valid) throw Object.assign(new Error('Blockhash not found'), { rpc: -32002 });
    const loadedWritable = d.parsed.lookups.flatMap(l => l.writable.map(i => d.tables[l.table]![i]!)), loadedReadonly = d.parsed.lookups.flatMap(l => l.readonly.map(i => d.tables[l.table]![i]!));
    const keys = [...d.parsed.staticKeys, ...loadedWritable, ...loadedReadonly], before = clone(state.store), working = clone(state.store);
    const result = execute(working, d.instructions, keys[0]!, d.parsed.header[0]);
    const final = result.err ? (() => { const s = clone(state.store), p = s.get(keys[0]!); if (p) p.lamports -= result.fee; return s; })() : working;
    const lamportsAt = (s: Store, k: string) => s.get(k)?.lamports ?? 0n;
    state.store = final; state.slot += 1;
    state.transactions.set(signature, { signature, slot: state.slot, height: state.blockHeight, bytes: txBase64, err: result.err, fee: result.fee, keys,
      loaded: { writable: loadedWritable, readonly: loadedReadonly }, pre: keys.map(k => lamportsAt(before, k)), post: keys.map(k => lamportsAt(final, k)),
      preTokens: tokenBalances(before, keys), postTokens: tokenBalances(final, keys), logs: result.logs, units: result.units,
      finalizedAt: state.blockHeight + (options.confirmationDelay ?? 0) });
    return signature;
  }

  // ---------------------------------------------------------------- the official Lend API loopback
  async function jupiterLendApi(path: string, body: Readonly<Record<string, unknown>>): Promise<unknown> {
    state.apiCalls.push({ path, body: { ...body } });
    if (path !== JL.operateInstructions) throw Object.assign(new Error('Not Found'), { status: 404 });
    const m = vaults.find(x => x.vaultId === body.vaultId) ?? (() => { throw Object.assign(new Error('Vault not found'), { status: 400 }); })();
    const signer = String(body.signer), newCol = BigInt(String(body.colAmount)), newDebt = BigInt(String(body.debtAmount)), ctx = vaultContext(state.store, m), id = m.vaultId;
    const existing = Number(body.positionId) > 0 ? state.store.get(jupiterLendPda.position(id, Number(body.positionId))) : null;
    if (Number(body.positionId) > 0 && !existing) throw Object.assign(new Error('Position not found'), { status: 400 });
    const position = existing ? decodeJupiterPosition(existing.data) : null, nftId = position?.nftId ?? ctx.state.nextPositionId;
    const result = finalPosition(m, ctx, position, newCol, newDebt), finalTick = result.netDebtRaw > 0n ? result.finalTick : JUPITER_LEND_TICKS.min;
    // Like the official builder (@jup-ag/lend getOperateContext): an INIT-tick (or new) position operates from MIN_TICK with tick id 0.
    const fromInit = !position || position.tick === JUPITER_LEND_TICKS.init;
    const currentTick = fromInit ? JUPITER_LEND_TICKS.min : position!.tick, currentTickId = fromInit ? 0 : position!.tickId;
    const meta = (pubkey: string, isSigner: boolean, isWritable: boolean) => ({ pubkey, isSigner, isWritable });
    const ix = (accounts: ReturnType<typeof meta>[], data: number[]) => ({ programId: JL.vaults, accounts, data: toBase64(Uint8Array.from(data)) });
    const disc = (name: keyof typeof JL.instructions) => [...Buffer.from(JL.instructions[name], 'hex')], u16 = (n: number) => [n & 255, n >> 8 & 255];
    const i32 = (n: number) => { const b = new Uint8Array(4); dv(b).setInt32(0, n, true); return [...b]; };
    const out: MockedOperateResponse['instructions'] = [];
    const borrowAta = ata(signer, m.debt.mint);
    if (options.apiCreatesBorrowAta !== false && !state.store.get(borrowAta)) out.push({ programId: S.associatedToken, data: toBase64(Uint8Array.of(1)), accounts: [meta(signer, true, true),
      meta(borrowAta, false, true), meta(signer, false, false), meta(m.debt.mint, false, false), meta(S.system, false, false), meta(S.token, false, false)] });
    const mint = jupiterLendPda.positionMint(id, nftId), positionKey = jupiterLendPda.position(id, nftId);
    if (!position) out.push(ix([meta(signer, true, true), meta(jupiterLendPda.vaultAdmin(), false, false), meta(jupiterLendPda.vaultState(id), false, true), meta(positionKey, false, true),
      meta(mint, false, true), meta(ata(signer, mint), false, true), meta(jupiterLendPda.metadata(mint), false, true), meta(S.token, false, false), meta(S.associatedToken, false, false),
      meta(S.system, false, false), meta(S.instructions, false, false), meta(S.metadata, false, false), meta(S.rent, false, false)], [...disc('initPosition'), ...u16(id), ...u32Bytes(nftId)]));
    const finalTickKey = jupiterLendPda.tick(id, finalTick), finalTickAccount = programAccount(state.store, finalTickKey);
    if (!finalTickAccount && finalTick !== JUPITER_LEND_TICKS.min) {
      out.push(ix([meta(signer, true, true), meta(m.vaultConfig, false, false), meta(finalTickKey, false, true), meta(S.system, false, false)], [...disc('initTick'), ...u16(id), ...i32(finalTick)]));
      if (finalTick !== currentTick) out.push(ix([meta(signer, true, true), meta(finalTickKey, false, false), meta(jupiterLendPda.tickIdLiquidation(id, finalTick, 0), false, true),
        meta(S.system, false, false)], [...disc('initTickIdLiquidation'), ...u16(id), ...i32(finalTick), ...u32Bytes(0)]));
    }
    const branchId = ctx.state.branchLiquidated ? ctx.state.totalBranchId + 1 : ctx.state.currentBranchId, branch = jupiterLendPda.branch(id, branchId);
    if (!programAccount(state.store, branch)) out.push(ix([meta(signer, true, true), meta(m.vaultConfig, false, false), meta(branch, false, true), meta(S.system, false, false)],
      [...disc('initBranch'), ...u16(id), ...u32Bytes(branchId)]));
    const totalIds = finalTickAccount ? decodeJupiterTick(finalTickAccount.data).totalIds : 0, oracle = decodeJupiterOracle(state.store.get(ctx.config.oracle)!.data);
    // loadRelevantTicksHasDebtArrays: [final, current]; a position on the topmost tick also needs the arrays up to the one above the top tick. Like
    // the official API on mainnet-beta (2026-11-29), [final, current] is not de-duplicated: the same array appears twice when both ticks share it.
    const arrayOf = (tick: number) => Math.floor((tick + 16383) / 2048), topmost = currentTick === ctx.state.topmostTick;
    const tickHasDebt = (topmost ? [...new Set([arrayOf(finalTick), ...Array.from({ length: Math.min(15, arrayOf(currentTick) + 1) - arrayOf(currentTick) + 1 }, (_, i) => arrayOf(currentTick) + i)])]
      : [arrayOf(finalTick), arrayOf(currentTick)]).map(i => jupiterLendPda.tickHasDebt(id, i));
    const liquidity = jupiterLendPda.liquidity(), c = m.collateral.mint, d = m.debt.mint, branches = ctx.state.currentBranchId > 0 ? [branch] : [];
    const accounts = [meta(signer, true, true), meta(ata(signer, c), false, true), meta(borrowAta, false, true), meta(JL.vaults, false, false), meta(JL.vaults, false, false),
      meta(JL.vaults, false, false), meta(m.vaultConfig, false, false), meta(jupiterLendPda.vaultState(id), false, true), meta(c, false, false), meta(d, false, false),
      meta(ctx.config.oracle, false, false), meta(positionKey, false, true), meta(ata(signer, mint), false, false), meta(jupiterLendPda.tick(id, currentTick), false, true),
      meta(finalTickKey, false, true), meta(jupiterLendPda.tickIdLiquidation(id, currentTick, currentTickId), false, false), meta(jupiterLendPda.tickIdLiquidation(id, finalTick, totalIds), false, true),
      meta(branch, false, true), meta(jupiterLendPda.tokenReserve(c), false, true), meta(jupiterLendPda.tokenReserve(d), false, true),
      meta(jupiterLendPda.userSupplyPosition(c, m.vaultConfig), false, true), meta(jupiterLendPda.userBorrowPosition(d, m.vaultConfig), false, true),
      meta(jupiterLendPda.rateModel(c), false, false), meta(jupiterLendPda.rateModel(d), false, false), meta(associatedTokenAddress(liquidity, c, S.token, S.associatedToken), false, true),
      meta(associatedTokenAddress(liquidity, d, S.token, S.associatedToken), false, true), meta(JL.vaults, false, false), meta(JL.vaults, false, false), meta(liquidity, false, false),
      meta(JL.liquidity, false, false), meta(JL.oracle, false, false), meta(S.token, false, false), meta(S.token, false, false), meta(S.associatedToken, false, false), meta(S.system, false, false),
      ...oracle.sources.map(s => meta(s.source, false, false)), ...branches.map(b => meta(b, false, true)), ...tickHasDebt.map(t => meta(t, false, true))];
    out.push(ix(accounts, [...disc('operate'), ...i128Bytes(newCol), ...i128Bytes(newDebt), 1, 1, ...u32Bytes(3), oracle.sources.length, branches.length, tickHasDebt.length]));
    const response: MockedOperateResponse = { nftId, instructions: out, addressLookupTableAddresses: [ctx.metadata.lookupTable] };
    options.tamperOperate?.(response, body);
    return JSON.parse(JSON.stringify(response)) as unknown;
  }

  // ---------------------------------------------------------------- RPC
  const value = (v: unknown) => ({ context: { slot: state.slot, apiVersion: 'mocked' }, value: v });
  async function rpc(method: string, params: readonly unknown[]): Promise<unknown> {
    switch (method) {
      case 'getGenesisHash': return options.genesisHash ?? profile.genesisHash;
      case 'getMinimumBalanceForRentExemption': return Number(RENT(Number(params[0])));
      case 'getMultipleAccounts': {
        const config = (params[1] ?? {}) as { minContextSlot?: number };
        if (config.minContextSlot !== undefined && config.minContextSlot > state.slot) throw Object.assign(new Error('Minimum context slot has not been reached'), { rpc: -32016 });
        return value((params[0] as string[]).map(k => accountValue(state.store, k)));
      }
      case 'getAccountInfo': return value(accountValue(state.store, params[0] as string));
      case 'getTokenAccountsByOwner': {
        const filter = params[1] as { mint?: string; programId?: string };
        return value([...state.store.keys()].flatMap(pubkey => { const t = token(state.store, pubkey);
          return t && t.owner === params[0] && (filter.mint ? t.mint === filter.mint : filter.programId === S.token) ? [{ pubkey, account: accountValue(state.store, pubkey) }] : []; }));
      }
      case 'getProgramAccounts': {
        const config = (params[1] ?? {}) as { filters?: ({ dataSize: number } | { memcmp: { offset: number; bytes: string } })[] };
        return [...state.store].filter(([, a]) => a.owner === params[0] && (config.filters ?? []).every(f => 'dataSize' in f ? a.data.length === f.dataSize : (() => {
          const bytes = base58Decode(f.memcmp.bytes); return a.data.length >= f.memcmp.offset + bytes.length && bytes.every((b, i) => a.data[f.memcmp.offset + i] === b); })()))
          .map(([pubkey]) => ({ pubkey, account: accountValue(state.store, pubkey) }));
      }
      case 'getLatestBlockhash': { const hash = blockhash(state.blockHeight); issued.set(hash, state.blockHeight + 150); return value({ blockhash: hash, lastValidBlockHeight: state.blockHeight + 150 }); }
      case 'getBlockHeight': return state.blockHeight;
      case 'getSlot': return state.slot;
      case 'getBlock': {
        // Instant finality: every slot up to the current one has a block (its height from a landed transaction, else counted back from the tip).
        const slot = Number(params[0]), t = [...state.transactions.values()].find(x => x.slot === slot);
        if (options.blocksUnavailable || !Number.isSafeInteger(slot) || slot > state.slot || !t && state.blockHeight - (state.slot - slot) < 0)
          throw Object.assign(new Error('Slot was skipped, or missing in long-term storage'), { rpc: -32007 });
        const height = t ? t.height : state.blockHeight - (state.slot - slot);
        return { blockHeight: height, blockTime: Number(state.now), parentSlot: slot - 1, blockhash: blockhash(height), previousBlockhash: blockhash(Math.max(0, height - 1)) };
      }
      case 'getFeeForMessage': {
        const message = parseMessageV0(fromBase64(params[0]));
        return value(Number(execute(clone(state.store), decompileMessageV0(message, tables(state.store, message)), message.staticKeys[0]!, message.header[0], false).fee));
      }
      case 'simulateTransaction': {
        state.simulations++;
        const d = decode(params[0]), config = (params[1] ?? {}) as { replaceRecentBlockhash?: boolean; accounts?: { addresses?: string[] } };
        const addresses = config.accounts?.addresses ?? [];
        const valid = issued.get(d.parsed.blockhash);
        if (!config.replaceRecentBlockhash && (valid === undefined || state.blockHeight > valid)) return value({ err: 'BlockhashNotFound', logs: [], unitsConsumed: 0, accounts: null, returnData: null });
        if (failing(d.instructions)) return value({ err: { InstructionError: [d.instructions.length - 1, { Custom: 6099 }] }, logs: ['Program log: MOCKED forced failure'],
          unitsConsumed: 40_000, accounts: null, returnData: null });
        const s = clone(state.store), result = execute(s, d.instructions, d.parsed.staticKeys[0]!, d.parsed.header[0]);
        // Like mainnet-beta: an account of the transaction that does not exist after it (closed, or never created) is a lamport-free System account.
        const txKeys = new Set([...d.parsed.staticKeys, ...d.parsed.lookups.flatMap(l => [...l.writable, ...l.readonly].map(i => d.tables[l.table]![i]!))]);
        const posted = (k: string) => accountValue(s, k) ?? (txKeys.has(k) ? { lamports: 0, owner: S.system, data: ['', 'base64'], executable: false, rentEpoch: 0, space: 0 } : null);
        return value({ err: result.err, logs: result.logs, unitsConsumed: result.units, accounts: result.err ? null : addresses.map(posted),
          returnData: result.returnData ? { programId: result.returnData.programId, data: [toBase64(result.returnData.data), 'base64'] } : null });
      }
      case 'sendTransaction': {
        state.sent.push(params[0] as string);
        if (options.send === 'DROPPED') return base58Encode(parseTransaction(fromBase64(params[0], 2048)).signatures[0]!);
        if (options.send === 'RPC_ERROR_DROPPED') throw Object.assign(new Error('Node is behind'), { rpc: -32005 });
        const signature = land(params[0] as string);
        if (options.send === 'RPC_ERROR_AFTER_LANDING') throw Object.assign(new Error('Request timed out'), { rpc: -32603 });
        return signature;
      }
      case 'getSignatureStatuses': return value((params[0] as string[]).map(sig => { const t = state.transactions.get(sig);
        return t ? { slot: t.slot, confirmations: null, err: t.err, confirmationStatus: state.blockHeight >= t.finalizedAt ? 'finalized' : 'confirmed' } : null; }));
      case 'getTransaction': { const t = state.transactions.get(params[0] as string);
        if (!t || state.blockHeight < t.finalizedAt) return null;
        return { slot: t.slot, blockTime: Number(state.now), version: 0, transaction: [t.bytes, 'base64'],
          meta: { err: t.err, fee: Number(t.fee), preBalances: t.pre.map(Number), postBalances: t.post.map(Number), preTokenBalances: t.preTokens, postTokenBalances: t.postTokens,
            loadedAddresses: t.loaded, innerInstructions: [], logMessages: t.logs, computeUnitsConsumed: t.units } }; }
      default: throw new Error('SOLANA_RPC_METHOD_DENIED');
    }
  }
  return { state, rpc, jupiterLendApi, ports: { jupiterLendApi }, profile, fundWallet, fundToken, createPosition, ata, label,
    /** Switch operate's deposit/payback rounding (for a landing that rounds differently from its Review's simulation). */
    setOperateRounding: (rounding: 'UP' | 'EXACT') => { options.operateRounding = rounding; },
    /** Move the mock clock (interest accrues) and the chain forward. */
    advanceTime: (seconds: number) => { state.now += BigInt(seconds); },
    advance: (blocks: number) => { state.blockHeight += blocks; state.slot += blocks; },
    account: (address: string) => state.store.get(address) ?? null, tokenAmount: (address: string) => token(state.store, address)?.amount ?? null,
    lamports: (address: string) => state.store.get(address)?.lamports ?? 0n,
    setAccount: (address: string, account: { lamports: bigint; owner: string; data: Uint8Array }) => state.store.set(address, { ...account, executable: false }),
    deleteAccount: (address: string) => state.store.delete(address) };
}
