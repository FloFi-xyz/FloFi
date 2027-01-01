// SPDX-License-Identifier: Apache-2.0
import { JUPITER_SOLANA_MAINNET, SOLANA_MAINNET_TOKENS } from './jupiter-solana.js';
import { ORCA_LIQUIDITY_PROFILES, orcaLiquidityProfile, type OrcaLiquidityProfile, type OrcaLiquidityToken } from './orca-liquidity-profiles.js';
import { SOLANA_MAINNET_TRANSFER } from './solana-transfer.js';

/** The pool's two reserve accounts, public like every address here: SOL, then USDC. */
const RESERVES = ['FMzVsENjscefpAtUJYBUTeJAYaKNfFQBHjTZE1AQRFYY', '7du3jFJK4rhf9JnZSQmhr6qPkgdQyJ88528qyxpYPPtL'] as const;
/**
 * BUILD-FLOFI-CLAIM-AND-YIELD-AUTOMATION-001: Meteora DLMM (Dynamic Liquidity Market Maker, program `lb_clmm`) concentrated liquidity on Solana
 * mainnet-beta: the same canonical `asset.liquidity.concentrated` action as Orca Whirlpools, on one verified pool. Real funds.
 *
 * DLMM and not DAMM v2: a DLMM position keeps its trading fees apart from its liquidity until its owner claims them, which is what a strategy that
 * collects yield periodically needs, and Meteora's SOL/USDC liquidity is in DLMM pools.
 *
 * Sources, checked 2026-12-31: the program IDL 0.13.1 published in the official SDK `@meteora-ag/dlmm` 2.0.1 (MeteoraAg/dlmm-sdk), and mainnet-beta
 * (genesis 5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d) at slot 487,997,263. LbPair BVRbyLjjfSBcoyiYFuxbgKYnWuiFaF9CSXEa5vdSZ9Hh is owned by the DLMM
 * program, pairs wrapped SOL (token X, 9 decimals) with Circle USDC (token Y, 6 decimals), is permissionless and enabled, has bin step 20 (0.20% between
 * prices), base factor 10,000 (base fee 0.20%, plus a variable part while the price moves), takes fees in the token that is sold, and has no reward
 * initialized in either of its two reward slots. Every simulation reads the pool again and refuses any difference, a reward included.
 *
 * Position model: a position is an account at a fresh keypair address. That keypair signs only to create the account; from then on the authority is
 * the `owner` stored in it, the owner's wallet. There is no NFT. Closing it returns its rent.
 *
 * The canonical range is stored in ticks. For this protocol a tick is a DLMM bin id: price(bin) = (1 + binStep / 10,000)^bin. A bin id is never read
 * as a Whirlpools tick: every reader selects the profile by chain AND protocol.
 */
export const METEORA_DLMM_MAINNET_LIQUIDITY = Object.freeze({
  chain: JUPITER_SOLANA_MAINNET.chain, network: 'Solana', cluster: 'mainnet-beta', walletChain: 'solana:mainnet',
  genesisHash: JUPITER_SOLANA_MAINNET.genesisHash, protocol: 'meteora-dlmm', adapterId: 'meteora.dlmm-mainnet-liquidity',
  providerLabel: 'Meteora DLMM', rpc: JUPITER_SOLANA_MAINNET.rpc, explorer: JUPITER_SOLANA_MAINNET.explorer,
  officialSource: 'https://github.com/MeteoraAg/dlmm-sdk', docsSource: 'https://docs.meteora.ag/overview/products/dlmm/what-is-dlmm',
  programs: Object.freeze({ dlmm: 'LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo', eventAuthority: 'D1ZN9Wj1fRSUQfCjhvnu1hqDMT7hzjzBBpi12nVniYD6',
    token: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', associatedToken: 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL',
    memo: 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr', system: '11111111111111111111111111111111', computeBudget: 'ComputeBudget111111111111111111111111111111' }),
  pool: Object.freeze({ address: 'BVRbyLjjfSBcoyiYFuxbgKYnWuiFaF9CSXEa5vdSZ9Hh', tokenMintA: SOLANA_MAINNET_TOKENS.SOL.mint, tokenMintB: SOLANA_MAINNET_TOKENS.USDC.mint,
    tokenVaultA: RESERVES[0], tokenVaultB: RESERVES[1], tickSpacing: 1, binStep: 20, baseFactor: 10_000 }),
  /** Token X / token Y of the pool are token0 / token1 of the canonical action. */
  token0: SOLANA_MAINNET_TOKENS.SOL, token1: SOLANA_MAINNET_TOKENS.USDC,
  /** Base fee in hundredths of a basis point: baseFactor x binStep / 10 (0.20%). The variable fee is added on top by the program. */
  feeTier: 2000,
  /** Anchor sha256("global:<name>")[0..8], as in the published IDL. */
  instructions: Object.freeze({ initializePosition2: '8f13f291d50f6873', addLiquidityByStrategy2: '03dd95da6f8d76d5', removeLiquidityByRange2: 'cc02c391359191cd',
    claimFee2: '70bf65ab1c907fbb', closePosition2: 'ae5a2373ba2893e2' }),
  /** Events are emitted by a self-invocation (`emit_cpi!`): this tag, then sha256("event:<name>")[0..8]. */
  eventTag: 'e445a52e51cb9a1d',
  events: Object.freeze({ positionCreate: '908efc549d352579', positionClose: 'ffc4106b1cca3580', addLiquidity: '1f5e7d5ae3343dba', removeLiquidity: '74f461e8671f983a',
    claimFee: '4b7a9a308c4a7ba3', claimFee2: 'e8abf2613a4d232d', compositionFee: '80977b6a1166718e' }),
  poolDiscriminator: '210b3162b565b10d', positionDiscriminator: '75b0d4c7f5b485b6', binArrayDiscriminator: '5c8e5cdc059446b5',
  binsPerArray: 70,
  /** The most prices one position opened here covers (one `initialize_position2` account). Longer positions, opened elsewhere, are read and not managed. */
  maximumBins: 70, minTick: -21_855, maxTick: 21_855,
  maximumSlippageBps: 300, reviewTtlSeconds: 60, baseFeeLamports: '5000', maximumComputeUnits: 1_400_000,
  /** The reviewed price of every Solana mainnet transaction FloFi builds. Without one Phantom inserts its own before signing (KAN-163, as on Orca). */
  computeUnitPriceMicroLamports: SOLANA_MAINNET_TRANSFER.computeUnitPriceMicroLamports,
  environment: 'MAINNET', provenance: 'PUBLIC_MAINNET', executedEvidence: 'PUBLIC_EXECUTED', bundleEnvironment: 'MAINNET_EXECUTED', realFunds: true,
  contractVersion: 'meteora-dlmm-mainnet', explorerTx: (signature: string) => `${JUPITER_SOLANA_MAINNET.explorer}/tx/${signature}`,
});
export type MeteoraLiquidityProfile = {
  readonly chain: string; readonly network: 'Solana'; readonly cluster: 'mainnet-beta'; readonly walletChain: 'solana:mainnet'; readonly genesisHash: string;
  readonly protocol: 'meteora-dlmm'; readonly adapterId: string; readonly providerLabel: string; readonly rpc: string; readonly explorer: string;
  readonly officialSource: string; readonly docsSource: string; readonly programs: typeof METEORA_DLMM_MAINNET_LIQUIDITY.programs;
  readonly pool: { readonly address: string; readonly tokenMintA: string; readonly tokenMintB: string; readonly tokenVaultA: string; readonly tokenVaultB: string;
    readonly tickSpacing: number; readonly binStep: number; readonly baseFactor: number };
  readonly token0: OrcaLiquidityToken; readonly token1: OrcaLiquidityToken; readonly feeTier: number;
  readonly instructions: typeof METEORA_DLMM_MAINNET_LIQUIDITY.instructions; readonly eventTag: string; readonly events: typeof METEORA_DLMM_MAINNET_LIQUIDITY.events;
  readonly poolDiscriminator: string; readonly positionDiscriminator: string; readonly binArrayDiscriminator: string; readonly binsPerArray: number;
  readonly maximumBins: number; readonly minTick: number; readonly maxTick: number;
  readonly maximumSlippageBps: number; readonly reviewTtlSeconds: number; readonly baseFeeLamports: string; readonly maximumComputeUnits: number;
  readonly computeUnitPriceMicroLamports: string; readonly environment: 'MAINNET'; readonly provenance: 'PUBLIC_MAINNET'; readonly executedEvidence: 'PUBLIC_EXECUTED';
  readonly bundleEnvironment: 'MAINNET_EXECUTED'; readonly realFunds: boolean; readonly contractVersion: string; explorerTx(signature: string): string };

/** A Solana runtime of the canonical concentrated-liquidity action. */
export type SolanaLiquidityProfile = OrcaLiquidityProfile | MeteoraLiquidityProfile;
export const METEORA_LIQUIDITY_PROFILES: readonly MeteoraLiquidityProfile[] = Object.freeze([METEORA_DLMM_MAINNET_LIQUIDITY]);
export const SOLANA_LIQUIDITY_PROFILES: readonly SolanaLiquidityProfile[] = Object.freeze([...ORCA_LIQUIDITY_PROFILES, ...METEORA_LIQUIDITY_PROFILES]);
export function meteoraLiquidityProfile(chain: string | null | undefined): MeteoraLiquidityProfile | null {
  return METEORA_LIQUIDITY_PROFILES.find(profile => profile.chain === chain) ?? null;
}
/** The runtime of a position by its chain AND protocol; a protocol this chain has no runtime for is null. */
export function solanaLiquidityProfile(chain: string | null | undefined, protocol: string | null | undefined): SolanaLiquidityProfile | null {
  return protocol === 'meteora-dlmm' ? meteoraLiquidityProfile(chain) : protocol === 'orca-whirlpools' ? orcaLiquidityProfile(chain) : null;
}
export const isMeteoraLiquidityProfile = (profile: SolanaLiquidityProfile): profile is MeteoraLiquidityProfile => profile.protocol === 'meteora-dlmm';
