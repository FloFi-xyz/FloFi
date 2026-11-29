// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { KAMINO_LEND_MAINNET, KAMINO_LEND_PROGRAM, KAMINO_MAIN_MARKET, type KaminoReserveMarket } from '@defi-workflow-engine/action-registry';
import { decodeLookupTable, fromBase64 } from '../src/solana.js';
import { createAtaIdempotent } from '../src/solana-lending.js';
import { assertKaminoReservePins, decodeKaminoLendingMarket, decodeKaminoObligation, decodeKaminoReserve, decodeKaminoUserMetadata, kaminoBorrowCurveRateBpsSf,
  kaminoBorrowV2Instruction, kaminoCollateralForLiquidity, kaminoDebtSf, kaminoDepositV2Instruction, kaminoElevationGroup, kaminoFarmUserStateAddress, kaminoFreeLiquidity,
  kaminoInitObligationFarmsForReserveInstruction,
  kaminoInitObligationInstruction, kaminoInitUserMetadataInstruction, kaminoInstructionName, kaminoLiquidityForCollateralSf, kaminoMarketAuthority, kaminoObligationAddress,
  kaminoObligationManageable, kaminoObligationView, kaminoRefreshObligationInstruction, kaminoRefreshReserveInstruction, kaminoRepayBuffer, kaminoRepayV2Instruction,
  kaminoReserveRates, kaminoReserveTotalSupplySf, kaminoRiskCheck, kaminoUserMetadataAddress, kaminoUtilizationSf, kaminoVanillaObligationId, kaminoWithdrawV2Instruction,
  KAMINO_DEFAULT_PUBKEY, type DecodedKaminoReserve, type KaminoReserveRef } from '../src/kamino-lend.js';
import { mockedKaminoSnapshot, MOCKED_KAMINO_SNAPSHOT_SLOT } from '../src/kamino-lend-mock.js';
import type { SolanaInstruction } from '../src/solana.js';

/**
 * PUBLIC_READ_ONLY fixtures: real mainnet-beta account bytes (one getMultipleAccounts at one slot), two decoded live KLend transactions and the official
 * Kamino Transactions API deposit-instructions output, all read on 2026-11-29. Nothing here reaches a network or signs anything.
 */
type RawAccount = { label?: string; slot?: number; owner: string; lamports: string; data: string };
const accounts = JSON.parse(readFileSync(new URL('./fixtures/kamino-mainnet-accounts.json', import.meta.url), 'utf8')) as {
  slot: number; recordedAt: string; genesisHash: string; accounts: Record<string, RawAccount>; research: { accounts: Record<string, RawAccount> } };
type FixtureInstruction = { programId: string; data: string; accounts: [string, boolean, boolean][]; position?: string };
const live = JSON.parse(readFileSync(new URL('./fixtures/kamino-mainnet-instructions.json', import.meta.url), 'utf8')) as {
  borrowV2: { signature: string; slot: number; instructions: FixtureInstruction[] }; withdrawV2: { signature: string; slot: number; instructions: FixtureInstruction[] };
  ktxDepositInstructions: { lookupTables: string[]; instructions: FixtureInstruction[] } };
const bytes = (address: string, set: Record<string, RawAccount> = accounts.accounts) => fromBase64(set[address]!.data, 1_000_000);
const MARKET = KAMINO_MAIN_MARKET.address, KLEND = KAMINO_LEND_PROGRAM.klend, FARMS = KAMINO_LEND_PROGRAM.farms;
const pins = KAMINO_LEND_MAINNET.markets.filter((m): m is KaminoReserveMarket => m.product === 'KAMINO_RESERVE');
const pin = (symbol: string) => pins.find(m => m.asset.symbol === symbol)!;
const SOL = pin('SOL'), USDC = pin('USDC'), USDT = pin('USDT');
const USDG = 'ESCkPWKHmgNE7Msf77n9yzqJd5kQVWWGy3o5Mgxhvavp', SCOPE = '3t4JZcueEzTbVP6kLxXrL3VpWx45jDer4eqysweBchNH';
const BORROWER = 'D754nL1y8Qo8YYGN9cXx5rdR8E4Pujhmch6fveb7WYn', WITHDRAWER = 'CWiSBYP3jePteVNo7FcnAQe2m9ikwDBugdMUJT9iEPhg', KTX = 'KUMtRazMP7vwvc2kthnGZ9Cq6ZsGRiYC97snMYepNx9';
const OBLIGATION_HP = 'HpHRYnTrL7iid18s29fCSrtNSsVxpWKDRfo1iyP85UYe', OBLIGATION_7E = '7ETSYZEDsE2ftujtquKtBkjtVfKDsARjbovomm8Ngqut', OBLIGATION_ZN = 'zncEB2kLmREYgbVG6aPS6D6NamMjDskXM5pwh5Ejmeu';
const reserve = (address: string, set?: Record<string, RawAccount>): KaminoReserveRef => ({ address, reserve: decodeKaminoReserve(bytes(address, set)) });
const flat = (ix: SolanaInstruction) => ({ programId: ix.programId, data: Buffer.from(ix.data).toString('hex'), accounts: ix.accounts.map(a => [a.pubkey, a.isSigner, a.isWritable]) });
const fixture = (ix: FixtureInstruction) => ({ programId: ix.programId, data: ix.data, accounts: ix.accounts });
/** A transaction's resolved roles are message-level: the fee payer is writable wherever it appears. */
const asMessage = (ix: SolanaInstruction, feePayer: string) => ({ ...flat(ix), accounts: ix.accounts.map(a => [a.pubkey, a.isSigner, a.isWritable || a.pubkey === feePayer]) });
const apy = (aprBpsSf: bigint) => { const apr = Number(aprBpsSf) / 2 ** 60 / 10_000, n = 63_072_000; return (1 + apr / n) ** n - 1; };

describe('Kamino account decoders (real mainnet-beta bytes)', () => {
  it('decodes the Main Market and derives its pinned authority', () => {
    expect(accounts.accounts[MARKET]!.owner).toBe(KLEND);
    const market = decodeKaminoLendingMarket(bytes(MARKET));
    expect(market).toMatchObject({ version: 1n, bumpSeed: 248, quoteCurrency: 'USD', name: 'SOL/BTC Market', emergencyMode: false, borrowDisabled: false,
      liquidationMaxDebtCloseFactorPct: 10, insolvencyRiskUnhealthyLtvPct: 95, globalAllowedBorrowValue: 300_000_000n, owner: '24LjDBukaUSHgPowcF2wY1XscnhChcBUDETN2UhBZMMT' });
    expect(kaminoMarketAuthority(MARKET)).toBe(KAMINO_MAIN_MARKET.authority);
    expect(accounts.accounts[KAMINO_MAIN_MARKET.authority]).toMatchObject({ owner: '11111111111111111111111111111111', data: '' });
  });
  it('decodes the Main Market elevation groups the research lists (id: ltv/liquidation, debt reserve) for read-only display', () => {
    const market = decodeKaminoLendingMarket(bytes(MARKET));
    expect(market.elevationGroups.map(g => [g.id, g.ltvPct, g.liquidationThresholdPct])).toEqual([[1, 85, 92], [2, 87, 92], [3, 85, 92], [4, 74, 80], [5, 70, 80], [6, 79, 80],
      [7, 79, 80], [8, 90, 95]]);
    expect([market.elevationGroups[0]!.debtReserve, market.elevationGroups[1]!.debtReserve, market.elevationGroups[2]!.debtReserve]).toEqual([USDC.reserve, SOL.reserve, USDT.reserve]);
    expect(kaminoElevationGroup(market, 2)).toMatchObject({ id: 2, ltvPct: 87, maxLiquidationBonusBps: 500, allowNewLoans: true });
    expect([kaminoElevationGroup(market, 0), kaminoElevationGroup(market, 9)]).toEqual([null, null]);
  });
  it('decodes the SOL, USDC and USDT reserves and matches every registry pin', () => {
    const expected = { SOL: [74, 80, 9, 125n, 15, 0, '955xWFhSDcDiUgUr4sBRtCpTLiMd4H5uZLAmgtP3R3sX', 90], USDC: [80, 90, 6, 100n, 10, 50, 'JAvnB9AKtgPsTEoKmn24Bq64UMoYcrtWtq42HHBdsPkh', 0],
      USDT: [80, 90, 6, 100n, 10, 50, '5pCqu9RFdL6QoN7KK4gKnAU6CjQFJot8nU7wpFK8Zwou', 0] } as const;
    for (const market of [SOL, USDC, USDT]) {
      expect(accounts.accounts[market.reserve]!.owner).toBe(KLEND);
      const r = decodeKaminoReserve(bytes(market.reserve)), [ltv, liq, decimals, bf, take, host, farm, cap] = expected[market.asset.symbol as 'SOL' | 'USDC' | 'USDT'];
      expect(() => assertKaminoReservePins(market, r)).not.toThrow();
      expect(r).toMatchObject({ lendingMarket: MARKET, farmCollateral: farm, farmDebt: KAMINO_DEFAULT_PUBKEY,
        liquidity: { mint: market.asset.mint, mintDecimals: decimals, supplyVault: market.vaults.liquiditySupply, feeVault: market.vaults.fee, tokenProgram: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA' },
        collateral: { mint: market.vaults.collateralMint, supplyVault: market.vaults.collateralSupply },
        config: { status: 0, loanToValuePct: ltv, liquidationThresholdPct: liq, borrowFactorPct: bf, protocolTakeRatePct: take, hostFixedInterestRateBps: host, interestRateBasis: 1,
          originationFeeSf: 0n, utilizationLimitBlockBorrowingAbovePct: cap, debtTermSeconds: 0n, emergencyMode: false,
          tokenInfo: { scopePriceFeed: SCOPE, pythPrice: KAMINO_DEFAULT_PUBKEY, switchboardPriceAggregator: KAMINO_DEFAULT_PUBKEY } } });
      expect(r.liquidity.marketPriceSf > 0n && r.collateral.mintTotalSupply > 0n && r.liquidity.cumulativeBorrowRateBsf >= 1n << 60n).toBe(true);
    }
    expect(decodeKaminoReserve(bytes(SOL.reserve)).config.borrowRateCurve.slice(0, 8).map(p => [p.utilizationRateBps, p.borrowRateBps]))
      .toEqual([[0, 119], [7000, 358], [8500, 441], [9000, 488], [9300, 723], [9500, 1792], [9700, 2391], [10000, 3586]]);
    // A Token-2022 Main Market reserve outside the registry decodes too (its pins are refused).
    const usdg = decodeKaminoReserve(bytes(USDG));
    expect(usdg.liquidity.tokenProgram).toBe('TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb');
    expect(() => assertKaminoReservePins(USDC, usdg)).toThrow('KAMINO_LEND_RESERVE_MISMATCH');
    expect(() => assertKaminoReservePins(USDT, decodeKaminoReserve(bytes(USDC.reserve)))).toThrow('KAMINO_LEND_RESERVE_MISMATCH');
  });
  it('decodes live obligations, user metadata and a farm user state', () => {
    const hp = decodeKaminoObligation(bytes(OBLIGATION_HP));
    expect(hp).toMatchObject({ tag: 0n, lendingMarket: MARKET, owner: BORROWER, elevationGroup: 0, referrer: KAMINO_DEFAULT_PUBKEY, hasDebt: true, borrowingDisabled: false });
    expect(hp.deposits.map(d => [d.index, d.reserve, d.depositedAmount])).toEqual([[0, SOL.reserve, 3_529_489_293n]]);
    expect(hp.borrows.map(b => [b.index, b.reserve])).toEqual([[0, USDG]]);
    expect(decodeKaminoObligation(bytes(OBLIGATION_7E))).toMatchObject({ owner: WITHDRAWER, deposits: [{ reserve: USDC.reserve, depositedAmount: 1_240_794_274n }], borrows: [] });
    expect(decodeKaminoUserMetadata(bytes('7CC4zKiETpd8eC5Cigc5dJWcmoBySum7i81Yk4FcGAm1'))).toEqual({ referrer: KAMINO_DEFAULT_PUBKEY, bump: 254n,
      userLookupTable: 'EvubMfTQwnG8TkB6jR9NV2AdTat1xsioE7AE3ojkRNdd', owner: BORROWER });
    const farm = accounts.accounts['4E9FXJPUbSZo6qnzM1q6HdgNHYUe3kg4C2oJavDG68Lc']!;
    expect([farm.owner, fromBase64(farm.data, 10_000).length]).toEqual([FARMS, KAMINO_LEND_PROGRAM.farmUserStateSize]);
    const table = decodeLookupTable(bytes(KAMINO_MAIN_MARKET.lookupTable));
    expect(accounts.accounts[KAMINO_MAIN_MARKET.lookupTable]!.owner).toBe('AddressLookupTab1e1111111111111111111111111');
    expect([table.active, table.addresses.length, table.authority]).toEqual([true, 254, 'sadmBTQm5HJsyzWHEjV4YwG9CiahZKVDVqAyS4Wx1zH']);
    for (const key of [SOL.reserve, USDC.reserve, USDT.reserve, SOL.vaults.liquiditySupply, USDC.vaults.collateralMint, MARKET]) expect(table.addresses).toContain(key);
  });
  it('refuses a wrong discriminator, a truncated or padded account', () => {
    const r = bytes(SOL.reserve), o = bytes(OBLIGATION_HP), m = bytes(MARKET);
    expect(() => decodeKaminoReserve(r.subarray(0, 8000))).toThrow('KAMINO_LEND_RESERVE_INVALID');
    expect(() => decodeKaminoReserve(Uint8Array.from([...r, 0]))).toThrow('KAMINO_LEND_RESERVE_INVALID');
    expect(() => decodeKaminoReserve(Uint8Array.from(r, (b, i) => i === 0 ? b ^ 1 : b))).toThrow('KAMINO_LEND_RESERVE_INVALID');
    expect(() => decodeKaminoObligation(r)).toThrow('KAMINO_LEND_OBLIGATION_INVALID');
    expect(() => decodeKaminoLendingMarket(o)).toThrow('KAMINO_LEND_MARKET_INVALID');
    expect(() => decodeKaminoUserMetadata(m.subarray(0, 1032))).toThrow('KAMINO_LEND_USER_METADATA_INVALID');
  });
  it('embeds exactly the fixture bytes in the MOCKED chain snapshot', () => {
    const snapshot = mockedKaminoSnapshot();
    expect(MOCKED_KAMINO_SNAPSHOT_SLOT).toBe(accounts.slot);
    expect(Object.keys(snapshot).sort()).toEqual([MARKET, SOL.reserve, USDC.reserve, USDT.reserve, KAMINO_MAIN_MARKET.lookupTable].sort());
    for (const [address, account] of Object.entries(snapshot)) expect(account).toEqual({ owner: accounts.accounts[address]!.owner, lamports: accounts.accounts[address]!.lamports,
      data: accounts.accounts[address]!.data });
  });
});

describe('Kamino PDAs (verified against live accounts and the official ktx output)', () => {
  it('derives user metadata, vanilla obligations, the market authority and farm user states', () => {
    expect(kaminoUserMetadataAddress(BORROWER)).toBe('7CC4zKiETpd8eC5Cigc5dJWcmoBySum7i81Yk4FcGAm1');
    expect(kaminoUserMetadataAddress(KTX)).toBe('DZmqwLUwoQYhA7Wuon77o5cJBzJ3kR662T1GLmMK6kmL');
    expect(kaminoObligationAddress(KTX, MARKET, 0)).toBe(OBLIGATION_ZN);
    expect(kaminoObligationAddress(BORROWER, MARKET, 1)).toBe(OBLIGATION_HP);
    expect(kaminoObligationAddress(BORROWER, MARKET, 0)).toBe('J3joKBMdGGmER3SzaqTPnCauCE47j83JzpnZMRsXFetY');
    expect(kaminoObligationAddress(WITHDRAWER)).toBe(OBLIGATION_7E);
    expect(kaminoVanillaObligationId(BORROWER, MARKET, OBLIGATION_HP)).toBe(1);
    expect(kaminoVanillaObligationId(KTX, MARKET, OBLIGATION_HP)).toBeNull();
    expect(() => kaminoObligationAddress(KTX, MARKET, 256)).toThrow('KAMINO_LEND_POSITION_INVALID');
    expect(kaminoFarmUserStateAddress('955xWFhSDcDiUgUr4sBRtCpTLiMd4H5uZLAmgtP3R3sX', OBLIGATION_HP)).toBe('4E9FXJPUbSZo6qnzM1q6HdgNHYUe3kg4C2oJavDG68Lc');
    expect(kaminoFarmUserStateAddress('JAvnB9AKtgPsTEoKmn24Bq64UMoYcrtWtq42HHBdsPkh', OBLIGATION_ZN)).toBe('J7Q3R378NsHxHv3kR7wpPzF3EgxF84xoLt6618Le46am');
    expect(kaminoFarmUserStateAddress('JAvnB9AKtgPsTEoKmn24Bq64UMoYcrtWtq42HHBdsPkh', OBLIGATION_7E)).toBe('5gebD7tyVc2BfQ4U1WcCMLUPn7GNSgmXpLH6YYrhDyzQ');
  });
});

describe('Kamino instructions, byte for byte against live mainnet', () => {
  const ktx = live.ktxDepositInstructions.instructions, usdc = reserve(USDC.reserve);
  it('reproduces the official ktx deposit-instructions sequence for a new wallet (index by index)', () => {
    expect(live.ktxDepositInstructions.lookupTables).toEqual([KAMINO_MAIN_MARKET.lookupTable]);
    expect(flat(createAtaIdempotent(KTX, KTX, USDC.asset.mint, 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'))).toEqual(fixture(ktx[1]!));
    // ktx also created a user lookup table (instruction 2); FloFi passes the default key instead and never creates one.
    expect(flat(kaminoInitUserMetadataInstruction(KTX, ktx[2]!.accounts[0]![0]))).toEqual(fixture(ktx[3]!));
    expect(Buffer.from(kaminoInitUserMetadataInstruction(KTX).data).toString('hex')).toBe('75a9b045c5170fa2' + '00'.repeat(32));
    expect(flat(kaminoInitObligationInstruction(KTX, MARKET, 0))).toEqual(fixture(ktx[4]!));
    expect(ktx[4]!.data).toBe('fb0ae74c1b0b9f600000');
    expect(flat(kaminoInitObligationFarmsForReserveInstruction({ owner: KTX, obligation: OBLIGATION_ZN, reserve: usdc, mode: 0 }))).toEqual(fixture(ktx[5]!));
    expect(flat(kaminoRefreshReserveInstruction(usdc))).toEqual(fixture(ktx[6]!));
    expect(flat(kaminoRefreshObligationInstruction(MARKET, OBLIGATION_ZN, null))).toEqual(fixture(ktx[7]!));
    const deposit = kaminoDepositV2Instruction({ owner: KTX, obligation: OBLIGATION_ZN, reserve: usdc, amount: 1_000_000n });
    expect(flat(deposit)).toEqual(fixture(ktx[8]!));
    expect([deposit.accounts.length, ktx[8]!.data]).toEqual([17, 'd8e0bf1bcc9766af' + '40420f0000000000']);
    expect(ktx.slice(3).map(ix => kaminoInstructionName({ programId: ix.programId, data: Buffer.from(ix.data, 'hex') }))).toEqual(['init_user_metadata', 'init_obligation',
      'init_obligation_farms_for_reserve', 'refresh_reserve', 'refresh_obligation', 'deposit_reserve_liquidity_and_obligation_collateral_v2']);
  });
  it('reproduces live borrow V2 transaction tubTH5Xjkq… (refreshes, refresh_obligation remaining accounts, 15-account borrow)', () => {
    const [ata, refreshSol, refreshUsdg, refreshObligation, borrow] = live.borrowV2.instructions;
    expect(live.borrowV2.signature.startsWith('tubTH5Xjkq')).toBe(true);
    expect(ata!.programId).toBe('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
    expect(asMessage(kaminoRefreshReserveInstruction(reserve(SOL.reserve)), BORROWER)).toEqual(fixture(refreshSol!));
    expect(asMessage(kaminoRefreshReserveInstruction(reserve(USDG)), BORROWER)).toEqual(fixture(refreshUsdg!));
    expect(asMessage(kaminoRefreshObligationInstruction(MARKET, OBLIGATION_HP, decodeKaminoObligation(bytes(OBLIGATION_HP))), BORROWER)).toEqual(fixture(refreshObligation!));
    const built = kaminoBorrowV2Instruction({ owner: BORROWER, obligation: OBLIGATION_HP, reserve: reserve(USDG), amount: 20_000_000n });
    expect(built.accounts.length).toBe(15);
    expect(built.accounts[0]).toEqual({ pubkey: BORROWER, isSigner: true, isWritable: false });
    expect(asMessage(built, BORROWER)).toEqual(fixture(borrow!));
    expect(borrow!.data).toBe('a1808ff5abc7c206' + '002d310100000000');
  });
  it('reproduces the 17-account withdraw V2 of live transaction 4geCwU6H… (a vault CPI, so the owner signs by PDA)', () => {
    const withdraw = live.withdrawV2.instructions.find(ix => ix.data.startsWith('eb34779895c51407'))!;
    const collateral = Buffer.from(withdraw.data, 'hex').readBigUInt64LE(8);
    expect([withdraw.position, collateral]).toEqual(['inner', 357_155_896n]);
    const built = kaminoWithdrawV2Instruction({ owner: WITHDRAWER, obligation: OBLIGATION_7E, reserve: reserve(USDC.reserve), amount: collateral });
    expect(built.accounts.map(a => [a.pubkey, a.isWritable])).toEqual(withdraw.accounts.map(([pubkey, , writable]) => [pubkey, writable]));
    expect(Buffer.from(built.data).toString('hex')).toBe(withdraw.data);
    expect(built.accounts[0]).toEqual({ pubkey: WITHDRAWER, isSigner: true, isWritable: true });
    const refresh = live.withdrawV2.instructions.filter(ix => ix.position === 'top');
    expect(flat(kaminoRefreshReserveInstruction(reserve(USDC.reserve)))).toEqual(fixture(refresh[0]!));
    expect(flat(kaminoRefreshObligationInstruction(MARKET, OBLIGATION_7E, decodeKaminoObligation(bytes(OBLIGATION_7E))))).toEqual(fixture(refresh[1]!));
  });
  it('builds repay V2 with the market authority after the farm accounts and None placeholders for a reserve without a debt farm', () => {
    const repay = kaminoRepayV2Instruction({ owner: BORROWER, obligation: OBLIGATION_HP, reserve: reserve(USDG), amount: (1n << 64n) - 1n });
    expect(repay.accounts.map(a => a.pubkey)).toEqual([BORROWER, OBLIGATION_HP, MARKET, USDG, '2u1tszSeqZ3qBWF3uNGPFc8TzMk2tdiwknnRMWGWjGWH', 'DGBo8HmL7pBWBZLGePjHQ73JKRE37HVZ7ZbjA2FYUZHZ',
      '89am6koCMhyHEXVtKP81qtyH1DqDx9xSEuVrHTGBJoYo', 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb', 'Sysvar1nstructions1111111111111111111111111', KLEND, KLEND,
      KAMINO_MAIN_MARKET.authority, FARMS]);
    expect(repay.accounts.map(a => a.isWritable)).toEqual([false, true, false, true, false, true, true, false, false, false, false, false, false]);
    expect(Buffer.from(repay.data).toString('hex')).toBe('74aed54cb435d290' + 'ff'.repeat(8));
    // A debt farm adds the obligation's farm user state and the farm, both writable.
    const withDebtFarm = { ...usdcWith({ farmDebt: 'GmJ2vXsDt8R5DNimAZc7Rtphr4oqecBVAx1psaTcVtrX' }) };
    const borrow = kaminoBorrowV2Instruction({ owner: KTX, obligation: OBLIGATION_ZN, reserve: withDebtFarm, amount: 1n });
    expect(borrow.accounts.slice(12).map(a => [a.pubkey, a.isWritable])).toEqual([[kaminoFarmUserStateAddress('GmJ2vXsDt8R5DNimAZc7Rtphr4oqecBVAx1psaTcVtrX', OBLIGATION_ZN), true],
      ['GmJ2vXsDt8R5DNimAZc7Rtphr4oqecBVAx1psaTcVtrX', true], [FARMS, false]]);
    expect(() => kaminoInitObligationFarmsForReserveInstruction({ owner: KTX, obligation: OBLIGATION_ZN, reserve: usdc, mode: 1 })).toThrow('KAMINO_LEND_FARM_STATE_INVALID');
  });
  it('refuses zero or out-of-range amounts, referred obligations and unknown instructions', () => {
    for (const amount of [0n, 1n << 64n, -1n]) expect(() => kaminoDepositV2Instruction({ owner: KTX, obligation: OBLIGATION_ZN, reserve: usdc, amount })).toThrow('KAMINO_LEND_AMOUNT_INVALID');
    const referred = { ...decodeKaminoObligation(bytes(OBLIGATION_7E)), referrer: KTX };
    expect(() => kaminoRefreshObligationInstruction(MARKET, OBLIGATION_7E, referred)).toThrow('KAMINO_LEND_OBLIGATION_UNSUPPORTED');
    expect(() => kaminoInstructionName({ programId: KLEND, data: Buffer.from('81c70402de271a2e', 'hex') })).toThrow('KAMINO_LEND_INSTRUCTION_UNKNOWN');
    expect(() => kaminoInstructionName({ programId: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', data: Uint8Array.of(3) })).toThrow('KAMINO_LEND_INSTRUCTION_UNKNOWN');
  });
  function usdcWith(patch: Partial<DecodedKaminoReserve>): KaminoReserveRef { return { address: USDC.reserve, reserve: { ...usdc.reserve, ...patch } }; }
});

describe('Kamino rate and risk math (bigint)', () => {
  it('reproduces the research-verified APYs from the reserves read when the official API reported them', () => {
    // API /reserves/metrics at that time: USDC borrowApy 0.057901 / supplyApy 0.041660; SOL 0.046561 / 0.034027 (the API cache lags ~2 minutes).
    const usdc = kaminoReserveRates(decodeKaminoReserve(bytes(USDC.reserve, accounts.research.accounts)))!;
    const sol = kaminoReserveRates(decodeKaminoReserve(bytes(SOL.reserve, accounts.research.accounts)))!;
    expect(accounts.research.accounts[USDC.reserve]!.slot).toBe(475_190_443);
    expect(apy(usdc.borrowAprBpsSf)).toBeCloseTo(0.057898, 5); expect(apy(usdc.supplyAprBpsSf)).toBeCloseTo(0.041656, 5);
    expect(apy(sol.borrowAprBpsSf)).toBeCloseTo(0.046558, 5); expect(apy(sol.supplyAprBpsSf)).toBeCloseTo(0.034024, 5);
    expect([usdc.utilizationBps, usdc.borrowAprBps, usdc.supplyAprBps]).toEqual([8842, 562, 408]);
  });
  it('is self-consistent on the capture slot: utilization from totals, supply = U x curve x (1 - take), borrow = curve + host', () => {
    for (const market of [SOL, USDC, USDT]) {
      const r = decodeKaminoReserve(bytes(market.reserve)), rates = kaminoReserveRates(r)!, u = kaminoUtilizationSf(r), curve = kaminoBorrowCurveRateBpsSf(r.config.borrowRateCurve, u);
      expect(rates.borrowAprBpsSf).toBe(curve + (BigInt(r.config.hostFixedInterestRateBps) << 60n));
      expect(rates.supplyAprBpsSf).toBe(u * curve / (1n << 60n) * BigInt(100 - r.config.protocolTakeRatePct) / 100n);
      expect(rates.supplyAprBps).toBeLessThan(rates.borrowAprBps);
      expect(kaminoReserveTotalSupplySf(r)).toBe((r.liquidity.availableAmount << 60n) + r.liquidity.borrowedAmountSf - r.liquidity.accumulatedProtocolFeesSf -
        r.liquidity.accumulatedReferrerFeesSf - r.liquidity.pendingReferrerFeesSf);
    }
  });
  it('interpolates the curve piecewise-linearly, truncates after 100% and refuses malformed curves', () => {
    const curve = [{ utilizationRateBps: 0, borrowRateBps: 100 }, { utilizationRateBps: 5000, borrowRateBps: 500 }, { utilizationRateBps: 10_000, borrowRateBps: 2500 },
      { utilizationRateBps: 10_000, borrowRateBps: 99_999 }];
    const at = (quarters: bigint) => kaminoBorrowCurveRateBpsSf(curve, (quarters << 60n) / 4n) >> 60n;
    expect([at(0n), at(1n), at(2n), at(3n), at(4n), at(6n)]).toEqual([100n, 300n, 500n, 1500n, 2500n, 2500n]);
    expect(() => kaminoBorrowCurveRateBpsSf([{ utilizationRateBps: 100, borrowRateBps: 0 }, { utilizationRateBps: 10_000, borrowRateBps: 1 }], 0n)).toThrow('KAMINO_LEND_RATE_CURVE_INVALID');
    expect(() => kaminoBorrowCurveRateBpsSf([{ utilizationRateBps: 0, borrowRateBps: 0 }, { utilizationRateBps: 5000, borrowRateBps: 1 }], 0n)).toThrow('KAMINO_LEND_RATE_CURVE_INVALID');
    const r = decodeKaminoReserve(bytes(USDC.reserve));
    expect(kaminoReserveRates({ ...r, config: { ...r.config, interestRateBasis: 0 } })).toBeNull();
  });
  it('converts liquidity and cTokens at the exchange rate (withdraw rounds the cTokens up) and accrues debt by the cumulative-rate ratio', () => {
    const r = decodeKaminoReserve(bytes(USDC.reserve)), c = kaminoCollateralForLiquidity(r, 1_000_000n);
    expect(kaminoLiquidityForCollateralSf(r, c) >= 1_000_000n << 60n).toBe(true);
    expect(kaminoLiquidityForCollateralSf(r, c - 1n) < 1_000_000n << 60n).toBe(true);
    const borrow = { borrowedAmountSf: 100n << 60n, cumulativeBorrowRateBsf: r.liquidity.cumulativeBorrowRateBsf * 100n / 101n };
    expect(kaminoDebtSf(borrow, r) >> 60n).toBe(101n);
    expect(kaminoDebtSf({ ...borrow, cumulativeBorrowRateBsf: r.liquidity.cumulativeBorrowRateBsf / 2n }, r) >> 60n).toBe(200n);
    expect(() => kaminoDebtSf({ ...borrow, cumulativeBorrowRateBsf: r.liquidity.cumulativeBorrowRateBsf + 1n }, r)).toThrow('KAMINO_LEND_OBLIGATION_INVALID');
    expect([kaminoRepayBuffer(5n), kaminoRepayBuffer(1_000_000n), kaminoRepayBuffer(1_000_001n)]).toEqual([10n, 1_000n, 1_001n]);
  });
  it('subtracts the withdraw queue (queued cTokens at the exchange rate) from the liquidity free to borrow or withdraw', () => {
    for (const market of [SOL, USDC, USDT]) {
      const r = decodeKaminoReserve(bytes(market.reserve));
      expect([r.queuedCollateralAmount, kaminoFreeLiquidity(r)]).toEqual([0n, r.liquidity.availableAmount]); // no queue on the capture slot
    }
    const r = decodeKaminoReserve(bytes(USDC.reserve)), q = kaminoCollateralForLiquidity(r, 1_000_000n);
    expect(kaminoFreeLiquidity({ ...r, queuedCollateralAmount: q })).toBe(r.liquidity.availableAmount - (kaminoLiquidityForCollateralSf(r, q) >> 60n));
    expect(kaminoFreeLiquidity({ ...r, queuedCollateralAmount: r.collateral.mintTotalSupply })).toBe(0n);
  });
  it('recomputes a live obligation view (SOL collateral, USDG debt) and states FloFi\'s 2x margin', () => {
    const hp = decodeKaminoObligation(bytes(OBLIGATION_HP)), reserves = new Map([[SOL.reserve, decodeKaminoReserve(bytes(SOL.reserve))], [USDG, decodeKaminoReserve(bytes(USDG))]]);
    const view = kaminoObligationView(OBLIGATION_HP, hp, reserves, accounts.slot, 'CHAIN_RECOMPUTED');
    expect(view).toMatchObject({ model: 'KAMINO_OBLIGATION', exists: true, tag: 0, elevationGroup: 0, lendingMarket: MARKET, slot: accounts.slot,
      deposits: [{ reserve: SOL.reserve, symbol: 'SOL', decimals: 9, collateralAmount: '3529489293' }], borrows: [{ reserve: USDG, symbol: null, decimals: 6 }] });
    const deposited = Number(view.depositedValueUsd), limit = Number(view.borrowLimitUsd), liquidation = Number(view.liquidationLimitUsd);
    expect(limit / deposited).toBeCloseTo(0.74, 4); expect(liquidation / deposited).toBeCloseTo(0.80, 4);
    expect([view.maxLtvBps, view.liquidationLtvBps]).toEqual([7399, 7999]);
    expect(Number(view.borrows[0]!.amount)).toBeGreaterThanOrEqual(40_019_988);
    const risk = kaminoRiskCheck('borrow', view);
    expect(risk).toMatchObject({ model: 'KAMINO_LTV', policy: 'FLOFI_LIQUIDATION_MULTIPLE_2', applies: true, liquidationBps: 7999, limitBps: 3999, passed: true });
    expect(kaminoRiskCheck('supply', view).applies).toBe(false);
    expect(kaminoRiskCheck('withdraw', view).applies).toBe(true);
    expect(kaminoRiskCheck('borrow', { ...view, adjustedDebtValueUsd: (liquidation / 2 + 0.01).toFixed(6) }).passed).toBe(false);
    expect(kaminoRiskCheck('borrow', { ...view, adjustedDebtValueUsd: (Math.floor(liquidation * 500_000) / 1_000_000).toFixed(6) }).passed).toBe(true);
    expect(kaminoObligationManageable(hp, reserves)).toBe(true);
    expect(kaminoObligationManageable(view)).toBe(false); // USDG is not a pinned reserve: only the decoded check can admit it
    expect(kaminoObligationManageable({ ...hp, elevationGroup: 2 }, reserves)).toBe(false);
    expect(kaminoObligationManageable({ ...hp, referrer: KTX }, reserves)).toBe(false);
    expect(() => kaminoObligationView(OBLIGATION_HP, { ...hp, elevationGroup: 2 }, reserves, 1, 'CHAIN_RECOMPUTED')).toThrow('KAMINO_LEND_OBLIGATION_UNSUPPORTED');
    // Read-only eMode display with the market's groups: group 2 (87% / 92%) for every deposit, borrow factor 1 (here USDG is 1 already).
    const market = decodeKaminoLendingMarket(bytes(MARKET)), emode = kaminoObligationView(OBLIGATION_HP, { ...hp, elevationGroup: 2 }, reserves, 1, 'CHAIN_RECOMPUTED', market);
    expect([emode.elevationGroup, emode.maxLtvBps, emode.liquidationLtvBps, emode.depositedValueUsd, emode.debtValueUsd]).toEqual([2, 8699, 9199, view.depositedValueUsd, view.debtValueUsd]);
    expect(kaminoObligationManageable(emode)).toBe(false);
    expect(() => kaminoObligationView(OBLIGATION_HP, { ...hp, elevationGroup: 9 }, reserves, 1, 'CHAIN_RECOMPUTED', market)).toThrow('KAMINO_LEND_OBLIGATION_UNSUPPORTED');
    expect(() => kaminoObligationView(OBLIGATION_HP, hp, new Map([[SOL.reserve, reserves.get(SOL.reserve)!]]), 1, 'CHAIN_RECOMPUTED')).toThrow('KAMINO_LEND_RESERVE_UNREADABLE');
    expect(kaminoObligationView('x', null, reserves, 5, 'SIMULATED')).toMatchObject({ exists: false, deposits: [], borrows: [], ltvBps: null, depositedValueUsd: '0.000000' });
  });
});
