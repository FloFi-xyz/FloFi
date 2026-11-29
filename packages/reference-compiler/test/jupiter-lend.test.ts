// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { JUPITER_LEND_MAINNET as P, JUPITER_LEND_PROGRAM as JL, KAMINO_LEND_MAINNET, SOLANA_LENDING_SYSTEM as S, type JupiterEarnMarket,
  type JupiterVaultMarket } from '@defi-workflow-engine/action-registry';
import { decodeJupiterBranch, decodeJupiterLending, decodeJupiterOracle, decodeJupiterPosition, decodeJupiterRateModel, decodeJupiterRewardsRateModel, decodeJupiterTick,
  decodeJupiterTokenReserve, decodeJupiterUserBorrowPosition, decodeJupiterUserSupplyPosition, decodeJupiterVaultConfig, decodeJupiterVaultMetadata, decodeJupiterVaultState,
  discoverJupiterLendPositions, discoverJupiterLendPositionsReport, discoverJupiterLendVaultPositionNfts, i128Bytes, inspectJupiterLendOperate, jupiterBorrowLimit, jupiterDebtRatioBps, jupiterEarnAccounts,
  jupiterEarnDepositInstruction, jupiterEarnDepositShares, jupiterEarnExchangePrice, jupiterEarnRedeemAssets, jupiterEarnRedeemInstruction, jupiterEarnRewardsAprBps,
  jupiterEarnWithdrawInstruction, jupiterEarnWithdrawShares, jupiterFinalTick, jupiterLendOperateReadSet, jupiterLendPda, jupiterLiquidityExchangePrices,
  jupiterLiquiditySupplyRateBps, jupiterPositionAmounts, jupiterRateModelBorrowRateBps, jupiterRatioAtTick, jupiterRewardsRates, jupiterTickAtRatio, jupiterVaultExchangePrices,
  jupiterVaultRiskLimitBps, jupiterWithdrawalLimit, jupiterWithdrawable, parseJupiterLendOperateResponse, readI128, readJupiterLendMarkets, readJupiterLendOraclePrice,
  JUPITER_LEND_I128_MIN, JUPITER_LEND_TICKS, JUPITER_LEND_VAULT_ACCOUNTS, type JupiterLendOperateExpectation, type JupiterUserSupplyPosition } from '../src/jupiter-lend.js';
import { createMockedJupiterLendChain, encodeMockedMint, encodeMockedPosition, encodeMockedTokenAccount, encodeMockedTokenReserve } from '../src/jupiter-lend-mock.js';
import { associatedTokenAddress, base58Encode, decodeLookupTable, fromBase64, toBase64 } from '../src/solana.js';
import type { RawSolanaAccount } from '../src/solana-swap.js';
import { discoverSolanaLendingPositions } from '../src/solana-lending-dispatch.js';

/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: Jupiter Lend adapter units against REAL mainnet account bytes and recorded official outputs
 * (PUBLIC_READ_ONLY fixtures, read-only captures) and the MOCKED loopback chain. Nothing here reaches a network or proves execution.
 */
type Fixture = { slot: number; capturedAt: string; provenance: string; accounts: Record<string, { label: string; owner: string; lamports: string; data: string }> };
const FIXTURE = JSON.parse(readFileSync(new URL('./fixtures/jupiter-lend-mainnet-accounts.json', import.meta.url), 'utf8')) as Fixture;
const OFFICIAL = JSON.parse(readFileSync(new URL('./fixtures/jupiter-lend-official-instructions.json', import.meta.url), 'utf8')) as {
  signer: string; api: Record<string, { response: { instructions: { programId: string; accounts: { pubkey: string; isSigner: boolean; isWritable: boolean }[]; data: string }[];
    nftId?: number; addressLookupTableAddresses?: string[] } }>; mainnetInstructions: { instruction: string; data: string; accounts: { pubkey: string; isSigner: boolean; isWritable: boolean }[] }[] };
const byLabel = (label: string) => { const e = Object.entries(FIXTURE.accounts).find(([, a]) => a.label === label); if (!e) throw new Error('fixture ' + label); return { address: e[0], ...e[1] }; };
const bytes = (label: string) => fromBase64(byLabel(label).data, 1_000_000);
const raw = (address: string): RawSolanaAccount => { const a = FIXTURE.accounts[address]; return a ? { lamports: BigInt(a.lamports), owner: a.owner, data: fromBase64(a.data, 1_000_000) } : null; };
const NOW_S = Math.floor(Date.parse(FIXTURE.capturedAt) / 1000) + 120, NOW = NOW_S * 1000;
const earn = (symbol: string) => P.markets.find(m => m.product === 'JUPITER_EARN' && m.asset.symbol === symbol) as JupiterEarnMarket;
const vault = (id: number) => P.markets.find(m => m.product === 'JUPITER_VAULT' && m.vaultId === id) as JupiterVaultMarket;
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', USDT = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', WSOL = 'So11111111111111111111111111111111111111112';
const sha8 = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16);
const attacker = base58Encode(createHash('sha256').update('attacker').digest());

describe('Jupiter Lend fixtures and program-derived addresses', () => {
  it('records real PUBLIC_READ_ONLY mainnet bytes at one slot', () => {
    expect(FIXTURE.provenance).toBe('PUBLIC_READ_ONLY');
    expect(FIXTURE.slot).toBeGreaterThan(475_000_000);
    expect(Object.keys(FIXTURE.accounts).length).toBeGreaterThan(50);
    expect(byLabel('earn.USDC.lending').owner).toBe(JL.lending);
    expect(byLabel('vault.1.config').owner).toBe(JL.vaults);
    expect(byLabel('vault.1.oracle').owner).toBe(JL.oracle);
    expect(byLabel('vault.1.lookupTable').owner).toBe(S.addressLookupTable);
  });
  it('derives every pinned Earn address with the official seeds', () => {
    expect(jupiterLendPda.liquidity()).toBe(JL.liquidityPda);
    expect(jupiterLendPda.lendingAdmin()).toBe(JL.lendingAdmin);
    expect(jupiterLendPda.vaultAdmin()).toBe(JL.vaultAdmin);
    for (const symbol of ['SOL', 'USDC', 'USDT']) {
      const m = earn(symbol), mint = m.asset.mint;
      expect(jupiterLendPda.fTokenMint(mint)).toBe(m.fTokenMint);
      expect(jupiterLendPda.lending(mint, m.fTokenMint)).toBe(m.lending);
      expect(jupiterLendPda.tokenReserve(mint)).toBe(m.tokenReserve);
      expect(jupiterLendPda.userSupplyPosition(mint, m.lending)).toBe(m.supplyPosition);
      expect(jupiterLendPda.rewardsRateModel(mint)).toBe(m.rewardsRateModel);
      expect(associatedTokenAddress(JL.liquidityPda, mint, S.token, S.associatedToken)).toBe(m.liquidityVault);
      expect(m.address).toBe(m.lending);
    }
    // Research values (official API and live reads).
    expect(jupiterLendPda.rateModel(USDC)).toBe('5pjzT5dFTsXcwixoab1QDLvZQvpYJxJeBphkyfHGn688');
    expect(jupiterLendPda.rateModel(WSOL)).toBe('Acvyi9HBGmqh3Exe1N4PjBVyY8fokq2AdC6fSLqV6KSo');
    expect(jupiterLendPda.userClaim(JL.lendingAdmin, USDC)).toBe('HN1r4VfkDn53xQQfeGDYrNuDKFdemAhZsHYRwBrFhsW');
  });
  it('derives every vault address, including the official API new-position accounts', () => {
    expect(jupiterLendPda.vaultConfig(1)).toBe(vault(1).vaultConfig);
    expect(jupiterLendPda.vaultConfig(2)).toBe(vault(2).vaultConfig);
    expect(jupiterLendPda.vaultState(1)).toBe('FU6R6LFuFUjq1PzquPxBbwvaSs3nxCNWUzi7JntkMZtf');
    expect(jupiterLendPda.vaultMetadata(1)).toBe('Gj9sZjoLtygBkn34PhKwTfEsQTHhWmgXywvF8gVTVHFY');
    expect(jupiterLendPda.userSupplyPosition(WSOL, vault(1).vaultConfig)).toBe('FxiMGrJ2MBatwxKmJPdddS4Gbijvj5QdipoQrmmBAXoQ');
    expect(jupiterLendPda.userBorrowPosition(USDC, vault(1).vaultConfig)).toBe('8W2SoErPPcYvbBvfSBHZECTXsFu8ZSLSYfQkaTatxKVv');
    // POST /borrow/operate-instructions (vault 1, nft 11162): position, mint, ticks −16383 and 2613, tick ids, branch 45, tick_has_debt 9 and 0.
    expect(jupiterLendPda.position(1, 11162)).toBe('3ccvhmw19gKrmuZ3VyBJVrXtT3ekeEqKGjqYXHxZZHvN');
    expect(jupiterLendPda.positionMint(1, 11162)).toBe('8ue7DxbDXEpC7a4cSMgpwUu5UcQxjtoh4tReKx1QErm6');
    expect(associatedTokenAddress(OFFICIAL.signer, jupiterLendPda.positionMint(1, 11162), S.token, S.associatedToken)).toBe('71C6XpXMSZ5Mk8uTXqeccavJF5R7X2L1sB5gHeKoBQmG');
    expect(jupiterLendPda.metadata(jupiterLendPda.positionMint(1, 11162))).toBe('2kYTTPQwtVzYRXk93stdczcLBcuN8nvve3oWaUMu84hj');
    expect(jupiterLendPda.tick(1, -16383)).toBe('3njvbnDi1h5wz7Z4W9djM5HVYgQWKJG5h96bgnfxTc6C');
    expect(jupiterLendPda.tick(1, 2613)).toBe('5CojGJmaX9Q9BQDNNLyqgS7WxT2qoqumdtU1a3oLWXrg');
    expect(jupiterLendPda.tickIdLiquidation(1, -16383, 0)).toBe('FGQRMrYSSPzYmWrHYDhkmgSyiMcX2W2XjJShFuNryhQg');
    expect(jupiterLendPda.tickIdLiquidation(1, 2613, 1)).toBe('5Y8eMweKvsmmgSMy65uJ1PZkYpSpaTsbThmKxrNaRdUc');
    expect(jupiterLendPda.branch(1, 45)).toBe('EnfHgsvDjjxq9tYA1B4QhZXGKVnSVxr2CiftFsWTWkcW');
    expect(jupiterLendPda.tickHasDebt(1, 9)).toBe('qUUMFH8N1NAfBkicWSs1HqwoSh8CjcGJTiieziy3or4');
    expect(jupiterLendPda.tickHasDebt(1, 0)).toBe('JAqdgDJimQnZD6CaueAfMqLmesBa6bXEuc9b8E6bm4i9');
    expect(() => jupiterLendPda.tick(1, 16384)).toThrow('JUPITER_LEND_TICK_OUT_OF_RANGE');
  });
  it('pins Anchor discriminators: sha256(global:<ix>) and sha256(account:<Name>)', () => {
    const ix: Record<string, string> = { deposit: 'deposit', withdraw: 'withdraw', redeem: 'redeem', initPosition: 'init_position', operate: 'operate', initTick: 'init_tick',
      initTickIdLiquidation: 'init_tick_id_liquidation', initBranch: 'init_branch', getExchangeRateOperate: 'get_exchange_rate_operate' };
    for (const [k, name] of Object.entries(ix)) expect(JL.instructions[k as keyof typeof JL.instructions]).toBe(sha8(`global:${name}`));
    const accounts: Record<string, string> = { lending: 'Lending', tokenReserve: 'TokenReserve', userSupplyPosition: 'UserSupplyPosition', userBorrowPosition: 'UserBorrowPosition',
      rateModel: 'RateModel', lendingRewardsRateModel: 'LendingRewardsRateModel', vaultConfig: 'VaultConfig', vaultState: 'VaultState', vaultMetadata: 'VaultMetadata',
      position: 'Position', oracle: 'Oracle' };
    for (const [k, name] of Object.entries(accounts)) expect(JL.accounts[k as keyof typeof JL.accounts].discriminator).toBe(sha8(`account:${name}`));
    expect(JUPITER_LEND_VAULT_ACCOUNTS.tick.discriminator).toBe(sha8('account:Tick'));
    expect(JUPITER_LEND_VAULT_ACCOUNTS.tickIdLiquidation.discriminator).toBe(sha8('account:TickIdLiquidation'));
    expect(JUPITER_LEND_VAULT_ACCOUNTS.branch.discriminator).toBe(sha8('account:Branch'));
    expect(JUPITER_LEND_VAULT_ACCOUNTS.tickHasDebtArray.discriminator).toBe(sha8('account:TickHasDebtArray'));
  });
});

describe('Jupiter Lend decoders on real mainnet accounts', () => {
  it('decodes the Earn USDC market and its relations', () => {
    const m = earn('USDC'), lending = decodeJupiterLending(bytes('earn.USDC.lending'));
    expect([lending.mint, lending.fTokenMint, lending.lendingId, lending.decimals, lending.rewardsRateModel, lending.tokenReservesLiquidity, lending.supplyPositionOnLiquidity])
      .toEqual([USDC, m.fTokenMint, 2, 6, m.rewardsRateModel, m.tokenReserve, m.supplyPosition]);
    expect(lending.tokenExchangePrice).toBeGreaterThan(1_071_000_000_000n);
    const reserve = decodeJupiterTokenReserve(bytes('liquidity.USDC.tokenReserve'));
    expect([reserve.mint, reserve.vault, reserve.feeOnInterest]).toEqual([USDC, m.liquidityVault, 1000]);
    expect(reserve.supplyExchangePrice).toBeGreaterThan(1_050_000_000_000n);
    const position = decodeJupiterUserSupplyPosition(bytes('earn.USDC.supplyPosition'));
    expect([position.protocol, position.mint, position.withInterest, position.status]).toEqual([m.lending, USDC, true, 0]);
    expect(decodeJupiterRateModel(bytes('liquidity.USDC.rateModel'))).toMatchObject({ mint: USDC, version: 2, rateAtZero: 0, kink1: 8800, rateAtKink1: 500, kink2: 9300, rateAtKink2: 700, rateAtMax: 1500 });
    expect(decodeJupiterRateModel(bytes('liquidity.SOL.rateModel'))).toMatchObject({ mint: WSOL, version: 1, kink1: 9000, rateAtKink1: 540, rateAtMax: 5000 });
    expect(decodeJupiterRewardsRateModel(bytes('earn.USDC.rewardsRateModel'))).toMatchObject({ mint: USDC, startTvl: 1_000_000_000n, duration: 15_811_200n,
      startTime: 1_792_529_164n, yearlyReward: 1_196_721_311_475n });
    expect(decodeJupiterRewardsRateModel(bytes('earn.SOL.rewardsRateModel'))).toMatchObject({ mint: WSOL, yearlyReward: 0n, startTime: 0n });
  });
  it('decodes both pinned vaults (config, state, metadata, oracle, lookup table, Liquidity positions)', () => {
    for (const [id, debt] of [[1, USDC], [2, USDT]] as const) {
      const config = decodeJupiterVaultConfig(bytes(`vault.${id}.config`));
      expect(config).toMatchObject({ vaultId: id, supplyRateMagnifier: 0, borrowRateMagnifier: 0, collateralFactor: 800, liquidationThreshold: 850, liquidationMaxLimit: 900,
        withdrawGap: 50, liquidationPenalty: 100, borrowFee: 0, vaultType: 0, liquidityProgram: JL.liquidity, oracleProgram: JL.oracle, supplyToken: WSOL, borrowToken: debt });
      const state = decodeJupiterVaultState(bytes(`vault.${id}.state`)), metadata = decodeJupiterVaultMetadata(bytes(`vault.${id}.metadata`));
      expect(state.vaultId).toBe(id);
      expect(state.nextPositionId).toBeGreaterThan(state.totalPositions);
      expect([metadata.vaultId, metadata.supplyMintDecimals, metadata.borrowMintDecimals]).toEqual([id, 9, 6]);
      expect(byLabel(`vault.${id}.lookupTable`).address).toBe(metadata.lookupTable);
      const table = decodeLookupTable(bytes(`vault.${id}.lookupTable`));
      expect(table.active).toBe(true);
      expect(table.addresses).toEqual(expect.arrayContaining([vault(id).vaultConfig, jupiterLendPda.vaultState(id), JL.liquidityPda]));
      const branch = decodeJupiterBranch(bytes(`vault.${id}.branch.${state.currentBranchId}`));
      expect([branch.vaultId, branch.branchId]).toEqual([id, state.currentBranchId]);
      expect(decodeJupiterUserBorrowPosition(bytes(`vault.${id}.borrowPosition`))).toMatchObject({ protocol: vault(id).vaultConfig, mint: debt, withInterest: true });
    }
    expect(decodeJupiterVaultConfig(bytes('vault.1.config')).oracle).toBe('6uU9EvKL1rSTyw3ZqKz4hMNEB4NBCo3D3rg3n13fymHm');
    expect(decodeJupiterVaultMetadata(bytes('vault.1.metadata')).lookupTable).toBe('3eB86bwSJanGwLo5WoMQZL7Bk7uubCRggZKshJKJVKwx');
    const oracle = decodeJupiterOracle(bytes('vault.1.oracle'));
    expect(oracle.sources).toEqual([{ source: 'CH31Xns5z3M1cTAbKW34jcxPPciazARpijcHj9rxtemt', invert: false, multiplier: 1n, divisor: 1n, sourceType: 4 }]);
  });
  it('decodes real positions and recomputes their debt from the tick (lend-read), matching the official API snapshot within accrual', () => {
    const position = decodeJupiterPosition(bytes('vault.1.position.7'));
    expect(position).toMatchObject({ vaultId: 1, nftId: 7, isSupplyOnly: false, tick: 2210, tickId: 1 });
    expect(position.positionMint).toBe(jupiterLendPda.positionMint(1, 7));
    const tick = decodeJupiterTick(bytes('vault.1.tick.2210'));
    expect([tick.vaultId, tick.tick, tick.isLiquidated, tick.totalIds]).toEqual([1, 2210, false, 1]);
    const config = decodeJupiterVaultConfig(bytes('vault.1.config')), state = decodeJupiterVaultState(bytes('vault.1.state'));
    const prices = jupiterVaultExchangePrices(config, state, decodeJupiterTokenReserve(bytes('liquidity.SOL.tokenReserve')), decodeJupiterTokenReserve(bytes('liquidity.USDC.tokenReserve')), state.lastUpdateTimestamp + 60n);
    const amounts = jupiterPositionAmounts(position, prices, 9, 6);
    // Official /borrow/positions (02:42Z): supply 60001517 lamports, borrow 1638079 USDC, dust 2137 — exchange prices only grow since then.
    expect(amounts.collateral).toBeGreaterThanOrEqual(60_001_517n);
    expect(amounts.collateral - 60_001_517n).toBeLessThan(5_000n);
    expect(amounts.debt).toBeGreaterThanOrEqual(1_638_079n);
    expect(amounts.debt - 1_638_079n).toBeLessThan(500n);
    expect(amounts.debtRaw).toBe(jupiterRatioAtTick(2210) * position.supplyAmount >> 48n);
    const supplyOnly = decodeJupiterPosition(bytes('vault.2.position.1'));
    expect([supplyOnly.vaultId, supplyOnly.nftId, supplyOnly.tick]).toEqual([2, 1, JUPITER_LEND_TICKS.init]);
    expect(jupiterPositionAmounts(supplyOnly, prices, 9, 6).debt).toBe(0n);
  });
  it('fails closed on a wrong discriminator, size or truncated data', () => {
    const lending = bytes('earn.USDC.lending');
    expect(() => decodeJupiterLending(lending.slice(0, 195))).toThrow('JUPITER_LEND_ACCOUNT_INVALID');
    expect(() => decodeJupiterTokenReserve(lending)).toThrow('JUPITER_LEND_ACCOUNT_INVALID');
    expect(() => decodeJupiterPosition(bytes('vault.1.state'))).toThrow('JUPITER_LEND_ACCOUNT_INVALID');
    expect(() => decodeJupiterVaultConfig(new Uint8Array(219))).toThrow('JUPITER_LEND_ACCOUNT_INVALID');
    expect(() => decodeJupiterTick(bytes('vault.1.branch.45'))).toThrow('JUPITER_LEND_ACCOUNT_INVALID');
    const oracle = bytes('vault.1.oracle'); new DataView(oracle.buffer, oracle.byteOffset).setUint32(10, 9, true);
    expect(() => decodeJupiterOracle(oracle)).toThrow('JUPITER_LEND_ACCOUNT_INVALID');
  });
});

describe('Jupiter Lend math (bigint; ported from the official read SDK)', () => {
  it('getRatioAtTick / getTickAtRatio: 1.0015^tick ×2^48, exact at 0, inverse within one tick', () => {
    expect(jupiterRatioAtTick(0)).toBe(1n << 48n);
    // Research worked example: tick 516 is a debt/collateral ratio of 2.167165.
    expect(Number(jupiterRatioAtTick(516) * 1_000_000n >> 48n)).toBe(2_167_165);
    for (const tick of [-16383, -5000, -1, 1, 10, 516, 2210, 2613, 9000, 16383]) {
      const ratio = jupiterRatioAtTick(tick);
      expect(jupiterRatioAtTick(tick > -16383 ? tick - 1 : tick)).toBeLessThanOrEqual(ratio);
      if (tick === JUPITER_LEND_TICKS.min || tick === JUPITER_LEND_TICKS.max) continue; // at/over the official getTickAtRatio bounds
      expect(jupiterTickAtRatio(ratio)).toBeGreaterThanOrEqual(tick - 1);
      expect(jupiterTickAtRatio(ratio)).toBeLessThanOrEqual(tick);
    }
    expect(jupiterRatioAtTick(JUPITER_LEND_TICKS.min)).toBe(6093n);
    expect(jupiterTickAtRatio(jupiterRatioAtTick(2613))).toBe(2612);
    expect(() => jupiterRatioAtTick(16384)).toThrow('JUPITER_LEND_TICK_OUT_OF_RANGE');
    expect(() => jupiterTickAtRatio(1n)).toThrow('JUPITER_LEND_RATIO_OUT_OF_RANGE');
    // A position's final tick always covers its debt (dust ≥ 0).
    for (const [col, debt] of [[10n ** 9n, 7n * 10n ** 9n], [123_456_789n, 4_000_000_000n], [5n * 10n ** 12n, 1n]] as const) {
      const tick = jupiterFinalTick(col, debt);
      expect(jupiterRatioAtTick(tick) * col >> 48n).toBeGreaterThanOrEqual(debt);
    }
    expect(jupiterFinalTick(10n ** 9n, 0n)).toBe(JUPITER_LEND_TICKS.min);
  });
  it('reproduces the research rate checks (USDC borrow rate 498 at 87.82%, jlUSDC rewards 26 bps)', () => {
    expect(jupiterRateModelBorrowRateBps(decodeJupiterRateModel(bytes('liquidity.USDC.rateModel')), 8782)).toBe(498);
    expect(jupiterRateModelBorrowRateBps(decodeJupiterRateModel(bytes('liquidity.SOL.rateModel')), 9000)).toBe(540);
    // Research decode of jlUSDC (token_exchange_price 1071435310903, supply 428773352350775) and the API rewardsRate 26.
    const rewards = decodeJupiterRewardsRateModel(bytes('earn.USDC.rewardsRateModel')), lending = { ...decodeJupiterLending(bytes('earn.USDC.lending')), tokenExchangePrice: 1_071_435_310_903n };
    expect(jupiterEarnRewardsAprBps(lending, rewards, 428_773_352_350_775n, 1_795_919_987n)).toBe(26);
    expect(jupiterRewardsRates(rewards, 0n).currentRate).toBe(0n);
  });
  it('accrues the jlToken price with rewards at 1e14 precision (not the @jup-ag/lend 1.0.0 1e12 term)', () => {
    const lending = decodeJupiterLending(bytes('earn.USDC.lending')), rewards = decodeJupiterRewardsRateModel(bytes('earn.USDC.rewardsRateModel'));
    const supply = BigInt(new DataView(bytes('earn.USDC.fTokenMint').buffer).getBigUint64(36, true)), t0 = lending.lastUpdateTimestamp;
    // No time, no liquidity growth: unchanged.
    expect(jupiterEarnExchangePrice(lending, rewards, supply, lending.liquidityExchangePrice, t0)).toBe(lending.tokenExchangePrice);
    // One day of rewards only, recomputed independently at the program's precision.
    const totalAssets = lending.tokenExchangePrice * supply / 10n ** 12n, rate14 = rewards.yearlyReward * 10n ** 14n / totalAssets;
    const expected = lending.tokenExchangePrice + lending.tokenExchangePrice * (rate14 * 86_400n / 31_536_000n) / 10n ** 14n;
    expect(jupiterEarnExchangePrice(lending, rewards, supply, lending.liquidityExchangePrice, t0 + 86_400n)).toBe(expected);
    const sdk12 = lending.tokenExchangePrice + lending.tokenExchangePrice * (rewards.yearlyReward * 10n ** 12n / totalAssets * 86_400n / 31_536_000n) / 10n ** 14n;
    expect(expected).toBeGreaterThan(sdk12);
    // Liquidity growth passes through 1:1 (1e14 return precision).
    const grown = lending.liquidityExchangePrice + lending.liquidityExchangePrice / 1000n;
    const noRewards = { ...rewards, yearlyReward: 0n };
    expect(jupiterEarnExchangePrice(lending, noRewards, supply, grown, t0)).toBe(lending.tokenExchangePrice + lending.tokenExchangePrice * ((grown - lending.liquidityExchangePrice) * 10n ** 14n / lending.liquidityExchangePrice) / 10n ** 14n);
  });
  it('liquidity exchange prices: borrow accrues at the stored rate, supply at rate × utilization × (1 − fee)', () => {
    const reserve = decodeJupiterTokenReserve(bytes('liquidity.USDC.tokenReserve')), t = reserve.lastUpdateTimestamp;
    expect(jupiterLiquidityExchangePrices(reserve, t)).toEqual({ supplyExchangePrice: reserve.supplyExchangePrice, borrowExchangePrice: reserve.borrowExchangePrice });
    const year = jupiterLiquidityExchangePrices(reserve, t + 31_536_000n);
    expect(year.borrowExchangePrice).toBe(reserve.borrowExchangePrice + reserve.borrowExchangePrice * BigInt(reserve.borrowRate) / 10_000n);
    const supplyGrowthBps = Number((year.supplyExchangePrice - reserve.supplyExchangePrice) * 10_000n / reserve.supplyExchangePrice);
    expect(Math.abs(supplyGrowthBps - reserve.borrowRate * reserve.lastUtilization / 10_000 * 0.9)).toBeLessThan(3);
    expect(Math.abs(jupiterLiquiditySupplyRateBps(reserve) - supplyGrowthBps)).toBeLessThan(3);
    expect(() => jupiterLiquidityExchangePrices({ ...reserve, supplyExchangePrice: 0n }, t)).toThrow('JUPITER_LEND_EXCHANGE_PRICE_INVALID');
  });
  it('vault exchange prices follow Liquidity growth, with additive magnifiers and the borrow side rounded up', () => {
    const config = decodeJupiterVaultConfig(bytes('vault.1.config')), state = decodeJupiterVaultState(bytes('vault.1.state'));
    const sr = decodeJupiterTokenReserve(bytes('liquidity.SOL.tokenReserve')), br = decodeJupiterTokenReserve(bytes('liquidity.USDC.tokenReserve')), t = state.lastUpdateTimestamp + 3_600n;
    const p = jupiterVaultExchangePrices(config, state, sr, br, t), liquiditySupply = jupiterLiquidityExchangePrices(sr, t).supplyExchangePrice;
    expect(p.vaultSupplyExchangePrice).toBe(state.vaultSupplyExchangePrice * (liquiditySupply * 10n ** 18n / state.liquiditySupplyExchangePrice) / 10n ** 18n);
    const magnified = jupiterVaultExchangePrices({ ...config, borrowRateMagnifier: 150 }, state, sr, br, t);
    expect(magnified.vaultBorrowExchangePrice - p.vaultBorrowExchangePrice).toBe(state.vaultBorrowExchangePrice * 3_600n * 150n / 10_000n / 31_536_000n);
    const reduced = jupiterVaultExchangePrices({ ...config, borrowRateMagnifier: -100 }, state, sr, br, t);
    expect(reduced.vaultBorrowExchangePrice).toBeLessThan(p.vaultBorrowExchangePrice);
    expect(() => jupiterVaultExchangePrices(config, { ...state, liquidityBorrowExchangePrice: br.borrowExchangePrice * 2n }, sr, br, t)).toThrow('JUPITER_LEND_EXCHANGE_PRICE_INVALID');
  });
  it('expanding withdrawal limit, withdrawable and debt ceiling (lend-read formulas)', () => {
    const position: JupiterUserSupplyPosition = { protocol: attacker, mint: USDC, withInterest: false, amount: 1_000_000n, withdrawalLimit: 1_000_000n, decayAmount: 0n,
      lastUpdate: 1_000n, expandPct: 2_500, expandDuration: 21_600, decayDuration: 0, baseWithdrawalLimit: 0n, status: 0 };
    expect(jupiterWithdrawalLimit(position, 1_000n)).toBe(1_000_000n);
    expect(jupiterWithdrawalLimit(position, 1_000n + 10_800n)).toBe(875_000n);
    expect(jupiterWithdrawalLimit(position, 1_000n + 86_400n)).toBe(750_000n);
    expect(jupiterWithdrawalLimit({ ...position, withdrawalLimit: 0n }, 5_000n)).toBe(0n);
    expect(jupiterWithdrawalLimit({ ...position, expandDuration: 0 }, 99_000n)).toBe(1_000_000n);
    expect(jupiterWithdrawable(position, 10n ** 12n, 10n ** 9n, 1_000n + 86_400n)).toBe(250_000n);
    expect(jupiterWithdrawable(position, 10n ** 12n, 100n, 1_000n + 86_400n)).toBe(100n);
    const borrow = { protocol: attacker, mint: USDC, withInterest: false, amount: 1_000n, debtCeiling: 1_100n, lastUpdate: 10n, expandPct: 2_000, expandDuration: 100,
      baseDebtCeiling: 500n, maxDebtCeiling: 1_150n, status: 0 };
    expect(jupiterBorrowLimit(borrow, 10n)).toBe(1_100n);
    expect(jupiterBorrowLimit(borrow, 60n)).toBe(1_150n);
    expect(jupiterBorrowLimit({ ...borrow, debtCeiling: 100n }, 10n)).toBe(500n);
  });
  it('Earn shares round in the protocol favour; debt ratio and FloFi limit in protocol terms', () => {
    expect(jupiterEarnDepositShares(1_000_000n, 1_071_435_310_903n)).toBe(933_327n);
    expect(jupiterEarnWithdrawShares(1_000_000n, 1_071_435_310_903n)).toBe(933_328n);
    expect(jupiterEarnRedeemAssets(933_327n, 1_071_435_310_903n)).toBe(999_999n);
    // Research example (vault 8): 14.9617 USDC against 6.475696 JLP at 3.6182314 USDC/JLP ≈ 63.9%.
    expect(jupiterDebtRatioBps(6_475_696n, 14_961_709n, 6, 6, 3_618_231_400_000_000n)).toBe(6385);
    expect(jupiterDebtRatioBps(0n, 0n, 9, 6, 1n)).toBe(0);
    expect(jupiterDebtRatioBps(0n, 1n, 9, 6, 1n)).toBeNull();
    expect(jupiterVaultRiskLimitBps({ collateralFactor: 800, liquidationThreshold: 850 })).toBe(4250);
    expect(jupiterVaultRiskLimitBps({ collateralFactor: 300, liquidationThreshold: 950 })).toBe(3000);
  });
  it('encodes and decodes Borsh i128 including the i128::MIN sentinel', () => {
    for (const v of [0n, 1n, -1n, 100_000_000n, -5_000_000n, JUPITER_LEND_I128_MIN, (1n << 127n) - 1n]) expect(readI128(Uint8Array.from(i128Bytes(v)), 0)).toBe(v);
    expect(JUPITER_LEND_I128_MIN.toString()).toBe('-170141183460469231731687303715884105728');
    expect(() => i128Bytes(1n << 127n)).toThrow('JUPITER_LEND_AMOUNT_INVALID');
  });
});

describe('Jupiter Lend Earn instructions (FloFi-encoded from the official IDL)', () => {
  const asJson = (ix: { programId: string; accounts: { pubkey: string; isSigner: boolean; isWritable: boolean }[]; data: Uint8Array }) =>
    ({ programId: ix.programId, accounts: ix.accounts, data: toBase64(ix.data) });
  it('deposit equals the official API deposit-instructions output byte for byte (17 accounts)', () => {
    const ix = jupiterEarnDepositInstruction(earn('USDC'), OFFICIAL.signer, 1_000_000n);
    expect(ix.accounts).toHaveLength(17);
    expect(Buffer.from(ix.data).toString('hex')).toBe('f223c68952e1f2b640420f0000000000');
    expect(asJson(ix)).toEqual(OFFICIAL.api.earnDepositInstructions!.response.instructions[0]);
  });
  it('withdraw equals the official API withdraw-instructions output (18 accounts, user_claim PDA)', () => {
    const ix = jupiterEarnWithdrawInstruction(earn('USDC'), OFFICIAL.signer, 1_000_000n);
    expect(ix.accounts).toHaveLength(18);
    expect(ix.accounts[11]).toEqual({ pubkey: 'HN1r4VfkDn53xQQfeGDYrNuDKFdemAhZsHYRwBrFhsW', isSigner: false, isWritable: true });
    expect(asJson(ix)).toEqual(OFFICIAL.api.earnWithdrawInstructions!.response.instructions[0]);
  });
  it('matches decoded finalized mainnet deposit and redeem instructions (account order, data)', () => {
    const [deposit, redeem] = OFFICIAL.mainnetInstructions;
    const m = earn('USDC'), signer = deposit!.accounts[0]!.pubkey, a = jupiterEarnAccounts(m, signer);
    const ours = jupiterEarnDepositInstruction(m, signer, BigInt('0x' + Buffer.from(Buffer.from(deposit!.data, 'hex').subarray(8)).reverse().toString('hex')));
    expect(Buffer.from(ours.data).toString('hex')).toBe(deposit!.data);
    // The mainnet depositor is a wrapper's account; every protocol account and flag in positions 3–16 is identical.
    expect(ours.accounts.slice(3).map(x => [x.pubkey, x.isWritable])).toEqual(deposit!.accounts.slice(3).map(x => [x.pubkey, x.isWritable]));
    expect(a.lendingAdmin).toBe(deposit!.accounts[4]!.pubkey);
    const shares = BigInt('0x' + Buffer.from(Buffer.from(redeem!.data, 'hex').subarray(8)).reverse().toString('hex'));
    const ourRedeem = jupiterEarnRedeemInstruction(m, redeem!.accounts[0]!.pubkey, shares);
    expect(Buffer.from(ourRedeem.data).toString('hex')).toBe(redeem!.data);
    // The aggregator passed the Liquidity program id as a None claim; FloFi passes the user_claim PDA like the SDK and API (slot 11 only differs).
    ourRedeem.accounts.forEach((x, i) => { if (i > 2 && i !== 11) expect(x.pubkey).toBe(redeem!.accounts[i]!.pubkey); });
  });
  it('the jlToken ATA uses the underlying token program and SOL is the wSOL mint', () => {
    const a = jupiterEarnAccounts(earn('SOL'), OFFICIAL.signer);
    expect(a.assetAccount).toBe(associatedTokenAddress(OFFICIAL.signer, WSOL, S.token, S.associatedToken));
    expect(a.shareAccount).toBe(associatedTokenAddress(OFFICIAL.signer, earn('SOL').fTokenMint, S.token, S.associatedToken));
  });
});

describe('Jupiter Lend vault operate: FloFi never trusts the provider', () => {
  const official = OFFICIAL.api.borrowOperateInstructions!.response;
  const clone = () => JSON.parse(JSON.stringify(official)) as typeof official & { nftId: number; addressLookupTableAddresses: string[] };
  const accountsMap = () => new Map(Object.keys(FIXTURE.accounts).map(k => [k, raw(k)]));
  const expectation = (over: Partial<JupiterLendOperateExpectation> = {}): JupiterLendOperateExpectation => ({ owner: OFFICIAL.signer, market: vault(1),
    config: decodeJupiterVaultConfig(bytes('vault.1.config')), state: decodeJupiterVaultState(bytes('vault.1.state')), metadata: decodeJupiterVaultMetadata(bytes('vault.1.metadata')),
    oracle: decodeJupiterOracle(bytes('vault.1.oracle')), position: { exists: false, nftId: 0, tick: JUPITER_LEND_TICKS.init, tickId: 0 }, newCol: 100_000_000n, newDebt: 5_000_000n,
    accounts: accountsMap(), ...over });
  const operate = (r: ReturnType<typeof clone>) => r.instructions[r.instructions.length - 1]!;
  const setData = (r: ReturnType<typeof clone>, patch: (d: Uint8Array) => void) => { const d = fromBase64(operate(r).data, 1024); patch(d); operate(r).data = toBase64(d); };
  const refuse = (mutate: (r: ReturnType<typeof clone>) => void, code: string, over: Partial<JupiterLendOperateExpectation> = {}) => {
    const r = clone(); mutate(r); expect(() => inspectJupiterLendOperate(r, expectation(over))).toThrow(code);
  };
  it('accepts the recorded official API response for a new vault 1 position (0.1 SOL, 5 USDC) after re-deriving everything from chain bytes', () => {
    expect(jupiterLendOperateReadSet(official)).toEqual(expect.arrayContaining([jupiterLendPda.tick(1, -16383), jupiterLendPda.tick(1, 2613), jupiterLendPda.branch(1, 45)]));
    const inspection = inspectJupiterLendOperate(official, expectation());
    expect(inspection).toMatchObject({ nftId: 11162, position: '3ccvhmw19gKrmuZ3VyBJVrXtT3ekeEqKGjqYXHxZZHvN', positionMint: '8ue7DxbDXEpC7a4cSMgpwUu5UcQxjtoh4tReKx1QErm6',
      positionTokenAccount: '71C6XpXMSZ5Mk8uTXqeccavJF5R7X2L1sB5gHeKoBQmG', initPosition: true, names: ['init-position', 'operate'],
      lookupTable: '3eB86bwSJanGwLo5WoMQZL7Bk7uubCRggZKshJKJVKwx', newCol: 100_000_000n, newDebt: 5_000_000n, currentTick: -16383, finalTick: 2613, replacedSetup: 0 });
    expect(inspection.created.map(c => c.kind)).toEqual(['POSITION', 'POSITION', 'POSITION', 'POSITION']);
    // Recorded data: d96ad06374972a87 | i128 100000000 | i128 5000000 | Some(Direct) | bytes[1,1,2].
    expect(Buffer.from(fromBase64(operate(clone()).data, 1024)).toString('hex')).toBe('d96ad06374972a8700e1f505000000000000000000000000404b4c000000000000000000000000000101030000000101' + '02');
  });
  it('refuses an amount, sign or sentinel that is not the intent', () => {
    refuse(r => setData(r, d => d.set(i128Bytes(100_000_001n), 8)), 'JUPITER_LEND_PROVIDER_AMOUNT_MISMATCH');
    refuse(r => setData(r, d => d.set(i128Bytes(-5_000_000n), 24)), 'JUPITER_LEND_PROVIDER_AMOUNT_MISMATCH');
    refuse(r => setData(r, d => d.set(i128Bytes(JUPITER_LEND_I128_MIN), 24)), 'JUPITER_LEND_PROVIDER_AMOUNT_MISMATCH');
    refuse(() => undefined, 'JUPITER_LEND_PROVIDER_AMOUNT_MISMATCH', { newDebt: JUPITER_LEND_I128_MIN });
  });
  it('refuses foreign accounts in every deterministic slot', () => {
    for (const index of [1, 2, 3, 4, 5, 6, 7, 8, 9, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34])
      refuse(r => { operate(r).accounts[index]!.pubkey = attacker; }, 'JUPITER_LEND_PROVIDER_INSTRUCTION_UNEXPECTED');
    refuse(r => { operate(r).accounts[11]!.pubkey = attacker; }, 'JUPITER_LEND_PROVIDER_POSITION_MISMATCH');
    refuse(r => { operate(r).accounts[12]!.pubkey = attacker; }, 'JUPITER_LEND_PROVIDER_POSITION_MISMATCH');
    refuse(r => { operate(r).accounts[15]!.pubkey = attacker; }, 'JUPITER_LEND_PROVIDER_ACCOUNT_FOREIGN');
    refuse(r => { operate(r).accounts[6]!.isWritable = true; }, 'JUPITER_LEND_PROVIDER_INSTRUCTION_UNEXPECTED');
  });
  it('refuses another vault\'s tick, branch or tick-has-debt account', () => {
    const otherTick = byLabel('vault.2.tick.2699').address, otherBranch = byLabel('vault.2.branch.25').address;
    const withAccounts = { accounts: new Map([...accountsMap()]) };
    refuse(r => { operate(r).accounts[14]!.pubkey = otherTick; }, 'JUPITER_LEND_PROVIDER_ACCOUNT_FOREIGN', withAccounts);
    refuse(r => { operate(r).accounts[14]!.pubkey = attacker; }, 'JUPITER_LEND_PROVIDER_ACCOUNT_FOREIGN');
    refuse(r => { operate(r).accounts[17]!.pubkey = otherBranch; }, 'JUPITER_LEND_PROVIDER_ACCOUNT_FOREIGN');
    refuse(r => { operate(r).accounts[36]!.pubkey = otherBranch; }, 'JUPITER_LEND_PROVIDER_ACCOUNT_FOREIGN');
    refuse(r => { operate(r).accounts[37]!.pubkey = jupiterLendPda.tickHasDebt(2, 9); }, 'JUPITER_LEND_PROVIDER_ACCOUNT_FOREIGN');
    // The official API repeats a shared bitmap array (final and current tick in the same array): a repeat of a derived array is not foreign.
    const repeated = clone(); operate(repeated).accounts[38]!.pubkey = operate(repeated).accounts[37]!.pubkey;
    expect(inspectJupiterLendOperate(repeated, expectation()).names).toEqual(['init-position', 'operate']);
    refuse(r => { operate(r).accounts[38]!.isWritable = false; }, 'JUPITER_LEND_PROVIDER_ACCOUNT_FOREIGN');
    // A tick created by a helper must be this operate's own final/current tick.
    refuse(r => { r.instructions.splice(1, 0, { programId: JL.vaults, data: toBase64(Uint8Array.from([...Buffer.from(JL.instructions.initTick, 'hex'), 1, 0, 0x10, 0, 0, 0])),
      accounts: [{ pubkey: OFFICIAL.signer, isSigner: true, isWritable: true }, { pubkey: vault(1).vaultConfig, isSigner: false, isWritable: false },
        { pubkey: jupiterLendPda.tick(1, 16), isSigner: false, isWritable: true }, { pubkey: S.system, isSigner: false, isWritable: false }] }); }, 'JUPITER_LEND_PROVIDER_ACCOUNT_FOREIGN');
  });
  it('refuses a wrong oracle, wrong oracle sources or a wrong lookup table', () => {
    refuse(r => { operate(r).accounts[10]!.pubkey = attacker; }, 'JUPITER_LEND_PROVIDER_ORACLE_MISMATCH');
    refuse(r => { operate(r).accounts[35]!.pubkey = attacker; }, 'JUPITER_LEND_PROVIDER_ORACLE_MISMATCH');
    refuse(r => setData(r, d => { d[46] = 2; }), 'JUPITER_LEND_PROVIDER_ORACLE_MISMATCH');
    refuse(r => { r.addressLookupTableAddresses = [attacker]; }, 'JUPITER_LEND_PROVIDER_LOOKUP_TABLE_MISMATCH');
    refuse(r => { r.addressLookupTableAddresses = []; }, 'JUPITER_LEND_PROVIDER_LOOKUP_TABLE_MISMATCH');
  });
  it('refuses extra or reordered instructions, foreign programs, other signers and malformed data', () => {
    refuse(r => { r.instructions.splice(1, 0, { programId: S.system, data: toBase64(Uint8Array.from([2, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0])),
      accounts: [{ pubkey: OFFICIAL.signer, isSigner: true, isWritable: true }, { pubkey: attacker, isSigner: false, isWritable: true }] }); }, 'JUPITER_LEND_PROVIDER_INSTRUCTION_UNEXPECTED');
    refuse(r => { r.instructions.push({ ...r.instructions[0]! }); }, 'JUPITER_LEND_PROVIDER_INSTRUCTION_UNEXPECTED');
    refuse(r => { r.instructions.reverse(); }, 'JUPITER_LEND_PROVIDER_INSTRUCTION_UNEXPECTED');
    refuse(r => { r.instructions.splice(0, 0, { ...r.instructions[0]! }); }, 'JUPITER_LEND_PROVIDER_INSTRUCTION_UNEXPECTED');
    refuse(r => { operate(r).accounts[29]!.isSigner = true; }, 'JUPITER_LEND_PROVIDER_SIGNER_UNEXPECTED');
    refuse(r => setData(r, d => { d[40] = 0; }), 'JUPITER_LEND_PROVIDER_INSTRUCTION_UNEXPECTED');
    refuse(r => setData(r, d => { d[41] = 2; }), 'JUPITER_LEND_PROVIDER_INSTRUCTION_UNEXPECTED');
    refuse(r => setData(r, d => { d[48] = 3; }), 'JUPITER_LEND_PROVIDER_INSTRUCTION_UNEXPECTED');
    refuse(r => { operate(r).data = toBase64(fromBase64(operate(r).data, 1024).slice(0, 48)); }, 'JUPITER_LEND_PROVIDER_INSTRUCTION_UNEXPECTED');
    refuse(r => { operate(r).programId = attacker; }, 'JUPITER_LEND_PROVIDER_INSTRUCTION_UNEXPECTED');
    // The bound owner is the only signer: the same response for someone else's wallet is refused.
    expect(() => inspectJupiterLendOperate(clone(), expectation({ owner: attacker }))).toThrow('JUPITER_LEND_PROVIDER_SIGNER_UNEXPECTED');
    for (const garbage of [null, [], { nftId: 'x' }, { nftId: 1, instructions: [], addressLookupTableAddresses: [] }, { nftId: 1, instructions: [{ programId: 'x' }], addressLookupTableAddresses: [] }])
      expect(() => parseJupiterLendOperateResponse(garbage)).toThrow('JUPITER_LEND_PROVIDER_RESPONSE_INVALID');
  });
  it('binds the position: nft id, init_position arguments and accounts, and existing vs new', () => {
    refuse(r => { r.nftId = 11163; }, 'JUPITER_LEND_PROVIDER_POSITION_MISMATCH');
    refuse(r => { const d = fromBase64(r.instructions[0]!.data, 64); d[10] = 0x9b; r.instructions[0]!.data = toBase64(d); }, 'JUPITER_LEND_PROVIDER_POSITION_MISMATCH');
    refuse(r => { r.instructions[0]!.accounts[5]!.pubkey = attacker; }, 'JUPITER_LEND_PROVIDER_POSITION_MISMATCH');
    refuse(r => { r.instructions.shift(); }, 'JUPITER_LEND_PROVIDER_POSITION_MISMATCH');
    // The same response for a position that already exists (nft 11162 bound) carries an init_position FloFi did not ask for.
    refuse(() => undefined, 'JUPITER_LEND_PROVIDER_INSTRUCTION_UNEXPECTED', { position: { exists: true, nftId: 11162, tick: JUPITER_LEND_TICKS.init, tickId: 0 } });
    // A next_position_id that moved since the read is refused (the race the official docs describe).
    refuse(() => undefined, 'JUPITER_LEND_PROVIDER_POSITION_MISMATCH', { state: { ...decodeJupiterVaultState(bytes('vault.1.state')), nextPositionId: 11163 } });
  });
  it('replaces only an exact owner supply/borrow ATA creation, refusing any other', () => {
    const create = (mint: string, owner = OFFICIAL.signer) => ({ programId: S.associatedToken, data: toBase64(Uint8Array.of(1)), accounts: [
      { pubkey: owner, isSigner: true, isWritable: true }, { pubkey: associatedTokenAddress(owner, mint, S.token, S.associatedToken), isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: false, isWritable: false }, { pubkey: mint, isSigner: false, isWritable: false }, { pubkey: S.system, isSigner: false, isWritable: false },
      { pubkey: S.token, isSigner: false, isWritable: false }] });
    const r = clone(); r.instructions.unshift(create(USDC));
    const inspection = inspectJupiterLendOperate(r, expectation());
    expect([inspection.replacedSetup, inspection.names]).toEqual([1, ['init-position', 'operate']]);
    refuse(x => { x.instructions.unshift(create(USDT)); }, 'JUPITER_LEND_PROVIDER_INSTRUCTION_UNEXPECTED');
    refuse(x => { const c = create(USDC); c.accounts[2]!.pubkey = attacker; x.instructions.unshift(c); }, 'JUPITER_LEND_PROVIDER_INSTRUCTION_UNEXPECTED');
  });
});

describe('Jupiter Lend oracle and market reads (MOCKED chain seeded from real bytes)', () => {
  const seeded = (options: Parameters<typeof createMockedJupiterLendChain>[0] = {}) => createMockedJupiterLendChain({ seed: FIXTURE.accounts, nowSeconds: NOW_S, ...options });
  it('reads the operate price by a read-only oracle simulation and fails closed without return data', async () => {
    const chain = seeded(), oracle = decodeJupiterOracle(bytes('vault.1.oracle'));
    const { value } = await chain.rpc('getLatestBlockhash', []) as { value: { blockhash: string } };
    // The fee payer only has to exist (nothing is signed): an unknown payer gets no simulation.
    await expect(readJupiterLendOraclePrice(chain.rpc, byLabel('vault.1.oracle').address, oracle, attacker, value.blockhash)).rejects.toThrow('JUPITER_LEND_ORACLE_UNAVAILABLE');
    expect(await readJupiterLendOraclePrice(chain.rpc, byLabel('vault.1.oracle').address, oracle, OFFICIAL.signer, value.blockhash)).toBe(70_384_627_670_000_000n);
    await expect(readJupiterLendOraclePrice(chain.rpc, byLabel('vault.1.oracle').address, { ...oracle, nonce: oracle.nonce + 1 }, OFFICIAL.signer, value.blockhash)).rejects.toThrow('JUPITER_LEND_ORACLE_UNAVAILABLE');
    const silent = seeded({ oracleWithoutReturnData: true }); silent.fundWallet(OFFICIAL.signer, 1_000_000_000n);
    await expect(readJupiterLendOraclePrice(silent.rpc, byLabel('vault.1.oracle').address, oracle, OFFICIAL.signer, value.blockhash)).rejects.toThrow('JUPITER_LEND_ORACLE_UNAVAILABLE');
  });
  it('lists the five pinned markets: Earn never collateral (rewards separate), vaults with CF/LT/LML, borrowable and oracle price', async () => {
    const chain = seeded(), views = await readJupiterLendMarkets(chain.rpc, P, NOW, { provenance: 'MOCKED' });
    expect(views.map(v => [v.marketId, v.status, v.product, v.collateralEligible])).toEqual([['jupiter-lend-earn-sol', 'ACTIVE', 'JUPITER_EARN', false],
      ['jupiter-lend-earn-usdc', 'ACTIVE', 'JUPITER_EARN', false], ['jupiter-lend-earn-usdt', 'ACTIVE', 'JUPITER_EARN', false],
      ['jupiter-lend-vault-1', 'ACTIVE', 'JUPITER_VAULT', true], ['jupiter-lend-vault-2', 'ACTIVE', 'JUPITER_VAULT', true]]);
    const usdc = views[1]!, sol = views[0]!, v1 = views[3]!;
    expect(usdc).toMatchObject({ borrowAprBps: null, incentives: 'INCLUDED_SEPARATELY', maxLtvBps: null, liquidationThresholdBps: null, price: null, priceQuote: null, provenance: 'MOCKED',
      notes: ['EARN_NOT_COLLATERAL'], operations: ['supply', 'withdraw'] });
    expect(usdc.supplyAprBps).toBe(jupiterLiquiditySupplyRateBps(decodeJupiterTokenReserve(bytes('liquidity.USDC.tokenReserve'))));
    expect(usdc.rewardsAprBps).toBeGreaterThan(10);
    expect(sol.rewardsAprBps).toBe(0);
    expect(BigInt(usdc.availableLiquidity!)).toBeGreaterThan(0n);
    expect(v1).toMatchObject({ maxLtvBps: 8000, liquidationThresholdBps: 8500, liquidationMaxLimitBps: 9000, liquidationPenaltyBps: 100, price: '70.384627', priceQuote: 'DEBT_TOKEN',
      incentives: 'NOT_INCLUDED', debt: { mint: USDC, symbol: 'USDC', decimals: 6, amount: '0' } });
    expect(v1.borrowAprBps).toBe(decodeJupiterTokenReserve(bytes('liquidity.USDC.tokenReserve')).borrowRate);
    expect(BigInt(v1.availableLiquidity!)).toBeGreaterThan(0n);
    expect(BigInt(v1.totalBorrow!)).toBeGreaterThan(0n);
  });
  it('marks a market it cannot verify UNAVAILABLE with a closed reason, and a missing oracle price null', async () => {
    const chain = seeded({ oracleWithoutReturnData: true });
    chain.deleteAccount(earn('USDT').tokenReserve);
    const views = await readJupiterLendMarkets(chain.rpc, P, NOW);
    expect(views[2]).toMatchObject({ status: 'UNAVAILABLE', supplyAprBps: null, notes: ['JUPITER_LEND_ACCOUNT_MISSING'] });
    expect(views[3]).toMatchObject({ status: 'ACTIVE', price: null, priceQuote: null });
    expect(views[3]!.notes).toContain('ORACLE_UNAVAILABLE');
    await expect(readJupiterLendMarkets(createMockedJupiterLendChain({ seed: FIXTURE.accounts, genesisHash: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG' }).rpc, P, NOW))
      .rejects.toThrow('JUPITER_LEND_WRONG_CLUSTER');
    await expect(readJupiterLendMarkets(chain.rpc, KAMINO_LEND_MAINNET, NOW)).rejects.toThrow('JUPITER_LEND_PROTOCOL_MISMATCH');
    // A tampered pin (reserve pointing at another vault token account) is never shown as a market.
    const tampered = seeded(), reserve = decodeJupiterTokenReserve(bytes('liquidity.SOL.tokenReserve'));
    tampered.setAccount(earn('SOL').tokenReserve, { lamports: 1n, owner: JL.liquidity, data: encodeMockedTokenReserve({ ...reserve, vault: attacker }) });
    expect((await readJupiterLendMarkets(tampered.rpc, P, NOW))[0]).toMatchObject({ status: 'UNAVAILABLE', notes: ['JUPITER_LEND_MARKET_MISMATCH'] });
  });
  it('discovers Earn shares in the owner ATA and pinned vault positions; other vaults, liquidated ones and other share accounts are reported, never silent', async () => {
    const chain = seeded(), owner = base58Encode(createHash('sha256').update('discovery-owner').digest());
    chain.fundWallet(owner, 1_000_000_000n);
    chain.fundToken(owner, earn('USDC').fTokenMint, 1_000_000n);
    const second = base58Encode(createHash('sha256').update('second-share-account').digest());
    chain.fundToken(owner, earn('USDC').fTokenMint, 500_000n, second);
    const kept = chain.createPosition(owner, 1, { collateral: 1_000_000_000n, debt: 10_000_000n });
    const liquidated = chain.createPosition(owner, 2, { collateral: 1_000_000_000n, debt: 20_000_000n, liquidated: true });
    // A position NFT of vault 8 (not pinned): a real-shaped Position PDA, its 1-of-1 mint and the owner's ATA.
    const mint8 = jupiterLendPda.positionMint(8, 77);
    chain.setAccount(jupiterLendPda.position(8, 77), { lamports: 1n, owner: JL.vaults, data: encodeMockedPosition({ vaultId: 8, nftId: 77, positionMint: mint8, isSupplyOnly: true,
      tick: JUPITER_LEND_TICKS.init, tickId: 0, supplyAmount: 5n, dustDebtAmount: 0n }) });
    chain.setAccount(mint8, { lamports: 1n, owner: S.token, data: encodeMockedMint(0, 1n) });
    chain.setAccount(associatedTokenAddress(owner, mint8, S.token, S.associatedToken), { lamports: 1n, owner: S.token, data: encodeMockedTokenAccount(mint8, owner, 1n) });
    const nfts = await discoverJupiterLendVaultPositionNfts(chain.rpc, P, owner);
    expect(nfts.map(n => [n.vaultId, n.nftId === kept.nftId || n.nftId === liquidated.nftId || n.nftId === 77, n.pinned, n.liquidated, n.manageable])).toEqual([
      [1, true, true, false, true], [2, true, true, true, false], [8, true, false, null, false]]);
    const views = await discoverJupiterLendPositions(chain.rpc, P, owner, NOW);
    expect(views).toHaveLength(2);
    const [earnView, vaultView] = views as [Extract<typeof views[number], { model: 'JUPITER_EARN' }>, Extract<typeof views[number], { model: 'JUPITER_VAULT' }>];
    // Simulate reads only the owner's ATA: the manageable Earn view is that balance (never a sum with the second account, which is reported).
    expect([earnView.model, earnView.shares, earnView.shareAccount]).toEqual(['JUPITER_EARN', '1000000', jupiterEarnAccounts(earn('USDC'), owner).shareAccount]);
    expect(BigInt(earnView.underlying.amount)).toBeGreaterThan(1_000_000n);
    const report = await discoverJupiterLendPositionsReport(chain.rpc, P, owner, NOW);
    expect(report.readOnly.size).toBe(0);
    expect(report.skipped).toEqual([{ position: liquidated.position, reason: 'JUPITER_LEND_POSITION_LIQUIDATED' },
      { position: jupiterLendPda.position(8, 77), reason: 'JUPITER_LEND_VAULT_NOT_SUPPORTED' }, { position: second, reason: 'JUPITER_LEND_SHARES_NOT_IN_OWNER_ATA' }]);
    const discovery = await discoverSolanaLendingPositions(chain.rpc, owner, ['jupiter-lend'], NOW);
    expect(discovery.complete).toBe(false);
    expect(discovery.positions.map(p => p.manageable)).toEqual([true, true]);
    expect(discovery.notices).toEqual(report.skipped.map(n => ({ protocol: 'jupiter-lend', reason: n.reason, position: n.position })));
    expect(vaultView).toMatchObject({ model: 'JUPITER_VAULT', vaultId: 1, position: kept.position, exists: true, oraclePrice: '70384627670000000', collateralFactorBps: 8000 });
    expect(BigInt(vaultView.debt.amount)).toBeGreaterThanOrEqual(9_999_999n);
    expect(vaultView.debtRatioBps).toBeGreaterThan(1000);
  });
  it('shows a pinned vault position whose NFT is outside the owner ATA, and shares only outside it, read-only (manageable false), and reports an unreadable tick', async () => {
    const chain = seeded(), owner = base58Encode(createHash('sha256').update('read-only-owner').digest());
    chain.fundWallet(owner, 1_000_000_000n);
    const holder = base58Encode(createHash('sha256').update('nft-holder-account').digest()), shares = base58Encode(createHash('sha256').update('other-share-account').digest());
    const away = chain.createPosition(owner, 1, { collateral: 1_000_000_000n, debt: 10_000_000n, holderAccount: holder });
    const unread = chain.createPosition(owner, 2, { collateral: 1_000_000_000n, debt: 20_000_000n });
    chain.fundToken(owner, earn('USDT').fTokenMint, 700_000n, shares);
    chain.deleteAccount(jupiterLendPda.tick(2, decodeJupiterPosition(chain.account(unread.position)!.data).tick));
    const report = await discoverJupiterLendPositionsReport(chain.rpc, P, owner, NOW);
    expect(report.positions.map(v => [v.model, v.model === 'JUPITER_VAULT' ? v.position : v.shareAccount])).toEqual([['JUPITER_EARN', shares], ['JUPITER_VAULT', away.position]]);
    expect(report.positions.every(v => report.readOnly.has(v))).toBe(true);
    expect(report.skipped).toEqual([{ position: unread.position, reason: 'JUPITER_LEND_LIQUIDATION_STATE_UNKNOWN' }]);
    const discovery = await discoverSolanaLendingPositions(chain.rpc, owner, ['jupiter-lend'], NOW);
    expect(discovery.positions.map(p => [p.marketId, p.manageable])).toEqual([['jupiter-lend-earn-usdt', false], ['jupiter-lend-vault-1', false]]);
    expect(discovery.notices).toEqual([{ protocol: 'jupiter-lend', reason: 'JUPITER_LEND_LIQUIDATION_STATE_UNKNOWN', position: unread.position }]);
  });
  it('classifies RPC failures: the cluster check and a dropped read are RPC_UNAVAILABLE, a refused position lookup POSITION_DISCOVERY_UNAVAILABLE, a malformed answer RPC_INVALID', async () => {
    const chain = seeded(), owner = base58Encode(createHash('sha256').update('rpc-failure-owner').digest());
    chain.fundWallet(owner, 1_000_000_000n);
    chain.createPosition(owner, 1, { collateral: 1_000_000_000n });
    chain.fundToken(owner, earn('USDC').fTokenMint, 1_000_000n);
    const failing = (method: string, error = 'SOLANA_RPC_RATE_LIMITED') => (m: string, params: readonly unknown[]) => m === method ? Promise.reject(new Error(error)) : chain.rpc(m, params);
    const codeOf = (promise: Promise<unknown>) => promise.then(() => null, (e: unknown) => (e as Error).message);
    expect(await codeOf(readJupiterLendMarkets(failing('getGenesisHash'), P, NOW))).toBe('JUPITER_LEND_RPC_UNAVAILABLE');
    expect(await codeOf(discoverJupiterLendPositionsReport(failing('getGenesisHash'), P, owner, NOW))).toBe('JUPITER_LEND_RPC_UNAVAILABLE');
    expect(await codeOf(readJupiterLendMarkets(failing('getMultipleAccounts'), P, NOW))).toBe('JUPITER_LEND_RPC_UNAVAILABLE');
    expect(await codeOf(discoverJupiterLendPositionsReport(failing('getTokenAccountsByOwner'), P, owner, NOW))).toBe('JUPITER_LEND_RPC_UNAVAILABLE');
    // The owner-scoped Position lookup refused (as a transport without that allowlisted filter would): Earn is still shown, vault discovery says why.
    const refused = await discoverJupiterLendPositionsReport(failing('getProgramAccounts', 'SOLANA_RPC_METHOD_DENIED'), P, owner, NOW);
    expect(refused.vaultDiscovery).toEqual({ status: 'UNAVAILABLE', reason: 'JUPITER_LEND_POSITION_DISCOVERY_UNAVAILABLE' });
    expect(refused.positions.map(v => v.model)).toEqual(['JUPITER_EARN']);
    const malformed = (m: string, params: readonly unknown[]) => m === 'getTokenAccountsByOwner' ? Promise.resolve({ value: 'not-a-list' }) : chain.rpc(m, params);
    expect(await codeOf(discoverJupiterLendPositionsReport(malformed, P, owner, NOW))).toBe('JUPITER_LEND_RPC_INVALID');
  });
});

describe('MOCKED Jupiter Lend chain on synthetic state', () => {
  it('runs without a snapshot: all five markets read ACTIVE', async () => {
    const chain = createMockedJupiterLendChain({ nowSeconds: NOW_S });
    const views = await readJupiterLendMarkets(chain.rpc, P, NOW, { provenance: 'MOCKED' });
    expect(views.every(v => v.status === 'ACTIVE')).toBe(true);
    const sol = decodeJupiterTokenReserve(chain.account(earn('SOL').tokenReserve)!.data);
    expect(sol.mint).toBe(WSOL);
  });
});
