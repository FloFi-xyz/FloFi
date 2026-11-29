// SPDX-License-Identifier: Apache-2.0
import { JUPITER_SOLANA_MAINNET, SOLANA_MAINNET_TOKENS, type SolanaTokenSymbol } from './jupiter-solana.js';
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the pinned Solana mainnet-beta lending registry — two independent protocol adapters.
 *
 * Kamino Lend (KLend). Sources: https://docs.kamino.com/ (borrowing, liquidations, markets), https://github.com/Kamino-Finance/klend
 * (master 686913ee, release 1.28.0) and the IDL (v1.25.0) in the MIT npm tarball @kamino-finance/klend-sdk 14.0.1 (read as data only,
 * not a dependency). Read from mainnet-beta at slots 475,190,179–475,192,648 on 2026-11-29: the program is executable (BPF upgradeable,
 * programData 9uSbGW1y9H5Av6H5TKxQ1wnFApSq2t3oEpfF2YfjDQGA); the Main Market ("SOL/BTC Market", isPrimary) is a 4,664-byte LendingMarket
 * whose authority PDA ['lma', market] is 9DrvZvyW… (bump 248); the three reserves below are 8,624-byte Reserve accounts of that market,
 * status Active, whose vault and collateral addresses equal the pinned values (legacy seeds [seed, market, mint]; never derive them).
 *
 * Jupiter Lend (Jupiter x Fluid). Sources: https://developers.jup.ag/docs/lend/ (architecture, program addresses, Earn and Borrow API),
 * https://docs.jup.ag/user-docs/earn/lend/ and the official IDLs at https://github.com/jup-ag/jupiter-lend @7960a14a. Two products that
 * are never mixed: EARN (Lending program; a deposit mints jlToken shares and is never collateral) and BORROW (isolated Vaults: one
 * collateral and one debt token, a position NFT). Read at the same slots: every program is executable (BPF upgradeable); the Earn
 * Lending accounts, jlToken mints, Liquidity reserves and vault configs below are owned by their programs with the listed relations.
 *
 * Scope: SOL, USDC and USDT only — the verified Solana assets FloFi already supports and the only Solana platform-fee settlement assets.
 * Every fact used to build a transaction is re-read from the chain at Simulate and compared with these pins; a mismatch fails closed.
 */
export type SolanaLendingProtocolId = 'kamino-lend' | 'jupiter-lend';
export type SolanaLendingOperationId = 'supply' | 'borrow' | 'repay' | 'withdraw';
export type SolanaLendingProduct = 'KAMINO_RESERVE' | 'JUPITER_EARN' | 'JUPITER_VAULT';
export type SolanaLendingAsset = { readonly symbol: SolanaTokenSymbol; readonly mint: string; readonly decimals: number; readonly program: 'spl-token';
  /** True for SOL: lent as wrapped SOL, wrapped from and unwrapped to the owner's native balance inside the reviewed transaction. */
  readonly native: boolean };
type MarketBase = { readonly id: string; readonly label: string; readonly address: string; readonly operations: readonly SolanaLendingOperationId[] };
export type KaminoReserveMarket = MarketBase & { readonly protocol: 'kamino-lend'; readonly product: 'KAMINO_RESERVE'; readonly lendingMarket: string;
  readonly reserve: string; readonly asset: SolanaLendingAsset;
  readonly vaults: { readonly liquiditySupply: string; readonly fee: string; readonly collateralMint: string; readonly collateralSupply: string } };
export type JupiterEarnMarket = MarketBase & { readonly protocol: 'jupiter-lend'; readonly product: 'JUPITER_EARN'; readonly lending: string;
  readonly asset: SolanaLendingAsset; readonly fTokenMint: string; readonly tokenReserve: string; readonly supplyPosition: string;
  readonly rewardsRateModel: string; readonly liquidityVault: string };
export type JupiterVaultMarket = MarketBase & { readonly protocol: 'jupiter-lend'; readonly product: 'JUPITER_VAULT'; readonly vaultId: number;
  readonly vaultConfig: string; readonly collateral: SolanaLendingAsset; readonly debt: SolanaLendingAsset };
export type SolanaLendingMarket = KaminoReserveMarket | JupiterEarnMarket | JupiterVaultMarket;

export type SolanaLendingProfile = {
  readonly protocol: SolanaLendingProtocolId; readonly adapterId: 'kamino.klend' | 'jupiter.lend'; readonly providerLabel: 'Kamino Lend' | 'Jupiter Lend';
  readonly flow: 'kamino-lending' | 'jupiter-lend'; readonly idPrefix: 'kamino' | 'jlend'; readonly codePrefix: 'KAMINO_LEND' | 'JUPITER_LEND';
  readonly network: 'Solana'; readonly cluster: 'mainnet-beta'; readonly chain: string; readonly genesisHash: string; readonly walletChain: 'solana:mainnet';
  readonly environment: 'MAINNET'; readonly provenance: 'PUBLIC_MAINNET'; readonly executedEvidence: 'PUBLIC_EXECUTED'; readonly bundleEnvironment: 'MAINNET_EXECUTED';
  readonly realFunds: true; readonly rpc: string; readonly explorer: string; readonly officialSources: readonly string[];
  readonly baseFeeLamports: string;
  /** The transaction carries its own reviewed priority fee (P0: wallets rewrite a transaction without one); the transfer profile's value. */
  readonly computeUnitPriceMicroLamports: string; readonly maximumComputeUnits: number; readonly reviewTtlSeconds: number;
  /** FloFi's liquidation margin: after a borrow or a withdraw with debt, debt stays at or below 1/2 of the protocol's liquidation limit. */
  readonly minimumLiquidationMultiple: 2;
  readonly markets: readonly SolanaLendingMarket[];
  explorerTx(signature: string): string;
};

const SOL = Object.freeze({ symbol: 'SOL', mint: SOLANA_MAINNET_TOKENS.SOL.mint, decimals: 9, program: 'spl-token', native: true } as const);
const USDC = Object.freeze({ symbol: 'USDC', mint: SOLANA_MAINNET_TOKENS.USDC.mint, decimals: 6, program: 'spl-token', native: false } as const);
const USDT = Object.freeze({ symbol: 'USDT', mint: SOLANA_MAINNET_TOKENS.USDT.mint, decimals: 6, program: 'spl-token', native: false } as const);
export const SOLANA_LENDING_ASSETS: readonly SolanaLendingAsset[] = Object.freeze([SOL, USDC, USDT]);
const ALL: readonly SolanaLendingOperationId[] = Object.freeze(['supply', 'borrow', 'repay', 'withdraw']);
const EARN: readonly SolanaLendingOperationId[] = Object.freeze(['supply', 'withdraw']);
const explorerTx = (signature: string) => `${JUPITER_SOLANA_MAINNET.explorer}/tx/${signature}`;
const base = { network: 'Solana', cluster: 'mainnet-beta', chain: JUPITER_SOLANA_MAINNET.chain, genesisHash: JUPITER_SOLANA_MAINNET.genesisHash,
  walletChain: 'solana:mainnet', environment: 'MAINNET', provenance: 'PUBLIC_MAINNET', executedEvidence: 'PUBLIC_EXECUTED', bundleEnvironment: 'MAINNET_EXECUTED',
  realFunds: true, rpc: JUPITER_SOLANA_MAINNET.rpc, explorer: JUPITER_SOLANA_MAINNET.explorer, baseFeeLamports: '5000', computeUnitPriceMicroLamports: '200000',
  reviewTtlSeconds: 60, minimumLiquidationMultiple: 2, explorerTx } as const;

/** Shared Solana programs and sysvars every lending transaction may name. */
export const SOLANA_LENDING_SYSTEM = Object.freeze({
  system: '11111111111111111111111111111111', token: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', token2022: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
  associatedToken: 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL', computeBudget: 'ComputeBudget111111111111111111111111111111',
  addressLookupTable: 'AddressLookupTab1e1111111111111111111111111', rent: 'SysvarRent111111111111111111111111111111111',
  instructions: 'Sysvar1nstructions1111111111111111111111111', metadata: 'metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s' });

/** KLend program constants (official IDL; Anchor discriminators sha256('global:<name>')[0..8] / sha256('account:<Name>')[0..8], hex). */
export const KAMINO_LEND_PROGRAM = Object.freeze({
  klend: 'KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD', farms: 'FarmsPZpWu9i7Kky8tPN37rs2TpmMrAZrC7S7vJa91Hr', scope: 'HFn8GnPADiny6XqUoWE8uRPPxb29ikn4yTuPa9MF2fWJ',
  instructions: Object.freeze({ initUserMetadata: '75a9b045c5170fa2', initObligation: 'fb0ae74c1b0b9f60', refreshReserve: '02da8aeb4fc91966',
    refreshObligation: '218493e497c04859', initObligationFarmsForReserve: '883f0fbad398a8a4',
    depositV2: 'd8e0bf1bcc9766af', borrowV2: 'a1808ff5abc7c206', repayV2: '74aed54cb435d290', withdrawV2: 'eb34779895c51407' }),
  accounts: Object.freeze({ lendingMarket: Object.freeze({ discriminator: 'f6723262489d1c78', size: 4664 }),
    reserve: Object.freeze({ discriminator: '2bf2ccca1af73b7f', size: 8624 }), obligation: Object.freeze({ discriminator: 'a8ce8d6a584caca7', size: 3344 }),
    userMetadata: Object.freeze({ discriminator: '9dd6dceb6287ab1c', size: 1032 }) }),
  /** Farm user state account size (Farms program), created by `init_obligation_farms_for_reserve`. */
  farmUserStateSize: 920,
});
export const KAMINO_MAIN_MARKET = Object.freeze({ address: '7u3HeHxYDLhnCoErrtycNokbQYbWGzLs6JSDqGAv5PfF', authority: '9DrvZvyWh1HuAoZxvYWMvkf2XCzryCpGgHqrMjyDWpmo',
  lookupTable: 'FGMSBiyVE8TvZcdQnZETAAKw28tkQJ2ccZy6pyp95URb', name: 'Main Market' });
const kamino = (id: string, symbol: string, reserve: string, asset: SolanaLendingAsset, vaults: KaminoReserveMarket['vaults']): KaminoReserveMarket => Object.freeze({
  id, label: `Kamino Main Market · ${symbol}`, address: reserve, operations: ALL, protocol: 'kamino-lend', product: 'KAMINO_RESERVE',
  lendingMarket: KAMINO_MAIN_MARKET.address, reserve, asset, vaults: Object.freeze(vaults) });
export const KAMINO_LEND_MAINNET: SolanaLendingProfile = Object.freeze({ ...base, protocol: 'kamino-lend', adapterId: 'kamino.klend', providerLabel: 'Kamino Lend',
  flow: 'kamino-lending', idPrefix: 'kamino', codePrefix: 'KAMINO_LEND', maximumComputeUnits: 800_000,
  officialSources: Object.freeze(['https://docs.kamino.com/', 'https://github.com/Kamino-Finance/klend', 'https://www.npmjs.com/package/@kamino-finance/klend-sdk']),
  markets: Object.freeze([
    kamino('kamino-main-sol', 'SOL', 'd4A2prbA2whesmvHaL88BH6Ewn5N4bTSU2Ze8P6Bc4Q', SOL, { liquiditySupply: 'GafNuUXj9rxGLn4y79dPu6MHSuPWeJR6UtTWuexpGh3U',
      fee: '3JNof8s453bwG5UqiXBLJc77NRQXezYYEBbk3fqnoKph', collateralMint: '2UywZrUdyqs5vDchy7fKQJKau2RVyuzBev2XKGPDSiX1', collateralSupply: '8NXMyRD91p3nof61BTkJvrfpGTASHygz1cUvc3HvwyGS' }),
    kamino('kamino-main-usdc', 'USDC', 'D6q6wuQSrifJKZYpR1M8R4YawnLDtDsMmWM1NbBmgJ59', USDC, { liquiditySupply: 'Bgq7trRgVMeq33yt235zM2onQ4bRDBsY5EWiTetF4qw6',
      fee: 'BbDUrk1bVtSixgQsPLBJFZEF7mwGstnD5joA1WzYvYFX', collateralMint: 'B8V6WVjPxW1UGwVDfxH2d2r8SyT4cqn7dQRK6XneVa7D', collateralSupply: '3DzjXRfxRm6iejfyyMynR4tScddaanrePJ1NJU2XnPPL' }),
    kamino('kamino-main-usdt', 'USDT', 'H3t6qZ1JkguCNTi9uzVKqQ7dvt2cum4XiXWom6Gn5e5S', USDT, { liquiditySupply: '2Eff8Udy2G2gzNcf2619AnTx3xM4renEv4QrHKjS1o9N',
      fee: 'ARCZqsnUpvPffquPjZR3sxpvScLQdbfZ5BGf3SZvyij7', collateralMint: 'B8zf4kojJbwgCRKA7rLaLhRCZBGhgAJp8wPBVZZHMhSv', collateralSupply: 'CTCpzgNbPwWQSYamu4ZomgFuHf8DUGwq8hSYWVLurSJD' }),
  ]) });

/** Jupiter Lend main-market program constants (official IDLs @7960a14a; identical in @jup-ag/lend 1.0.0's embedded IDLs). */
export const JUPITER_LEND_PROGRAM = Object.freeze({
  liquidity: 'jupeiUmn818Jg1ekPURTpr4mFo29p46vygyykFJ3wZC', lending: 'jup3YeL8QhtSx1e253b2FDvsMNC87fDrgQZivbrndc9', vaults: 'jupr81YtYssSyPt8jbnGuiWon5f6x9TcDEFxYe3Bdzi',
  oracle: 'jupnw4B6Eqs7ft6rxpzYLJZYSnrpRgPcr589n5Kv4oc', rewardsRateModel: 'jup7TthsMgcR9Y3L277b8Eo9uboVSmu1utkuXHNUKar',
  /** PDA ['liquidity'] (Liquidity), ['lending_admin'] (Lending), ['vault_admin'] (Vaults). */
  liquidityPda: '7s1da8DduuBFqGra5bJBjpnvL5E9mGzCuMk1Qkh4or2Z', lendingAdmin: '5nmGjA4s7ATzpBQXC5RNceRpaJ7pYw2wKsNBWyuSAZV6', vaultAdmin: '4Pgx2M7ZsDRvXU4CitoT94EJUohxqSk3eBuLsoz834dm',
  instructions: Object.freeze({ deposit: 'f223c68952e1f2b6', withdraw: 'b712469c946da122', redeem: 'b80c569546c461e1', initPosition: 'c5140a0161a0b15b',
    operate: 'd96ad06374972a87', initTick: '160d3e8d4959b21d', initTickIdLiquidation: '386e79a998f156b7', initBranch: 'a25b3917e45d6f15',
    getExchangeRateOperate: 'aea67e0a7a995ecb' }),
  accounts: Object.freeze({ lending: Object.freeze({ discriminator: '87c75210f983b6f1', size: 196 }), tokenReserve: Object.freeze({ discriminator: '15123b8778141f0c', size: 192 }),
    userSupplyPosition: Object.freeze({ discriminator: 'cadb88763db11592', size: 124 }), userBorrowPosition: Object.freeze({ discriminator: '497e417bdc7ec518', size: 120 }),
    rateModel: Object.freeze({ discriminator: '5e03cbdb6b8904a2', size: 53 }), lendingRewardsRateModel: Object.freeze({ discriminator: 'a6484783ac4aa6b5', size: 89 }),
    vaultConfig: Object.freeze({ discriminator: '63562bd8b866774d', size: 219 }), vaultState: Object.freeze({ discriminator: 'e4c452a562d2eb98', size: 127 }),
    vaultMetadata: Object.freeze({ discriminator: 'f8b1f45d43137539', size: 44 }), position: Object.freeze({ discriminator: 'aabc8fe47a40f7d0', size: 71 }),
    oracle: Object.freeze({ discriminator: '8bc283b38cb3e5f4' }) }),
  /** Official Lend REST API (same api.jup.ag gateway and `x-api-key` as the existing Jupiter swap provider). Builds vault operate only. */
  api: 'https://api.jup.ag/lend/v1', operateInstructions: '/borrow/operate-instructions',
});
const earn = (id: string, symbol: string, asset: SolanaLendingAsset, pins: Omit<JupiterEarnMarket, 'id' | 'label' | 'address' | 'operations' | 'protocol' | 'product' | 'asset'>): JupiterEarnMarket =>
  Object.freeze({ id, label: `Jupiter Lend Earn · ${symbol}`, address: pins.lending, operations: EARN, protocol: 'jupiter-lend', product: 'JUPITER_EARN', asset, ...pins });
const vault = (vaultId: number, vaultConfig: string, collateral: SolanaLendingAsset, debt: SolanaLendingAsset): JupiterVaultMarket => Object.freeze({
  id: `jupiter-lend-vault-${vaultId}`, label: `Jupiter Lend Borrow · ${collateral.symbol}/${debt.symbol}`, address: vaultConfig, operations: ALL,
  protocol: 'jupiter-lend', product: 'JUPITER_VAULT', vaultId, vaultConfig, collateral, debt });
export const JUPITER_LEND_MAINNET: SolanaLendingProfile = Object.freeze({ ...base, protocol: 'jupiter-lend', adapterId: 'jupiter.lend', providerLabel: 'Jupiter Lend',
  flow: 'jupiter-lend', idPrefix: 'jlend', codePrefix: 'JUPITER_LEND', maximumComputeUnits: 600_000,
  officialSources: Object.freeze(['https://developers.jup.ag/docs/lend/', 'https://docs.jup.ag/user-docs/earn/lend/', 'https://github.com/jup-ag/jupiter-lend']),
  markets: Object.freeze([
    earn('jupiter-lend-earn-sol', 'SOL', SOL, { lending: 'BeAqbxfrcXmzEYT2Ra62oW2MqkuFDHaCtps47Mzg6Zj3', fTokenMint: '2uQsyo1fXXQkDtcpXnLofWy88PxcvnfH2L8FPSE62FVU',
      tokenReserve: '4Y66HtUEqbbbpZdENGtFdVhUMS3tnagffn3M4do59Nfy', supplyPosition: '4SkEYxmiRgQ4VYyvh9VB4k39M49BpqazyzDUFDzJhXQm',
      rewardsRateModel: 'CkeQGDRsgMZcCaU8cZEdC2aFAohia4jLzL36RaLcUDsR', liquidityVault: '5JP5zgYCb9W37QQLgAHRHuinFLrKt87akDY1CgZoTPzr' }),
    earn('jupiter-lend-earn-usdc', 'USDC', USDC, { lending: '2vVYHYM8VYnvZqQWpTJSj8o8DBf1wM8pVs3bsTgYZiqJ', fTokenMint: '9BEcn9aPEmhSPbPQeFGjidRiEKki46fVQDyPpSQXPA2D',
      tokenReserve: '94vK29npVbyRHXH63rRcTiSr26SFhrQTzbpNJuhQEDu', supplyPosition: 'Hf9gtkM4dpVBahVSzEXSVCAPpKzBsBcns3s8As3z77oF',
      rewardsRateModel: '5xSPBiD3TibamAnwHDhZABdB4z4F9dcj5PnbteroBTTd', liquidityVault: 'BmkUoKMFYBxNSzWXyUjyMJjMAaVz4d8ZnxwwmhDCUXFB' }),
    earn('jupiter-lend-earn-usdt', 'USDT', USDT, { lending: 'F7tLdeF2YZZex9MR8HgGggyFiz7UU2UgUube2tmfwNPE', fTokenMint: 'Cmn4v2wipYV41dkakDvCgFJpxhtaaKt11NyWV8pjSE8A',
      tokenReserve: 'Enao27EWUV2fv3rUqwknJ1eRaM5aAeN5ijeCrM9tayRX', supplyPosition: 'HVPCmWZ1TN4jUpmewkALAsHSFGLJ1YnYcfVjVai3Pcix',
      rewardsRateModel: 'AU7sGinWFZkurwrEdQ9Q8qMtgU6W3GNKfCeCnGQKcBeQ', liquidityVault: '4HTRHjdgy4VSVRcsumuzVFCgWywNhjGsD5oG3kqAt5vo' }),
    vault(1, 'nMzVs8GiXMVUENEwkev7JZfDcCENmz18ScheeVRdnb1', SOL, USDC),
    vault(2, 'Hkw9798CjV3666pcWiaSbQ6eaAq5geUErn3bnbzpp94y', SOL, USDT),
  ]) });

export const SOLANA_LENDING_PROFILES: readonly SolanaLendingProfile[] = Object.freeze([KAMINO_LEND_MAINNET, JUPITER_LEND_MAINNET]);
export function solanaLendingProfile(protocol: string, chain: string = JUPITER_SOLANA_MAINNET.chain): SolanaLendingProfile | null {
  return SOLANA_LENDING_PROFILES.find(profile => profile.protocol === protocol && profile.chain === chain) ?? null;
}
/** A registry market by its on-chain address (the node's `market` input); never by symbol. */
export function solanaLendingMarket(profile: SolanaLendingProfile, address: string): SolanaLendingMarket | null {
  return profile.markets.find(market => market.address === address) ?? null;
}
export function solanaLendingMarketById(id: string): { profile: SolanaLendingProfile; market: SolanaLendingMarket } | null {
  for (const profile of SOLANA_LENDING_PROFILES) { const market = profile.markets.find(m => m.id === id); if (market) return { profile, market }; }
  return null;
}
/** The asset an operation moves in a market (vault: collateral for supply/withdraw, debt for borrow/repay), or null when unsupported. */
export function solanaLendingAssetOf(market: SolanaLendingMarket, operation: SolanaLendingOperationId): SolanaLendingAsset | null {
  if (!market.operations.includes(operation)) return null;
  if (market.product === 'JUPITER_VAULT') return operation === 'supply' || operation === 'withdraw' ? market.collateral : market.debt;
  return market.asset;
}
/** Markets of a profile that support an operation for an exact asset identity (mint + decimals). */
export function solanaLendingMarketsFor(profile: SolanaLendingProfile, operation: SolanaLendingOperationId, mint?: string, decimals?: number): SolanaLendingMarket[] {
  return profile.markets.filter(market => { const asset = solanaLendingAssetOf(market, operation);
    return asset !== null && (mint === undefined || asset.mint === mint && (decimals === undefined || asset.decimals === decimals)); });
}
