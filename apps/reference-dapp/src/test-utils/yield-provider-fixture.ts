// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001: rows in the SCHEMA of the external yield provider's list and chart, for tests only. Every rate, amount, pool id and time is
 * INVENTED, because the provider's terms do not allow its data to be republished and this repository is public. The field names, types, nulls and quirks are the real
 * ones (read on 2026-12-23): percent rates, a `null` that is not 0, mixed-case EVM addresses, case-sensitive mints, market names in `poolMeta` and no timestamp on the
 * free list. Token addresses are public chain facts, taken from FloFi's own registry.
 */
export type RawYieldRow = Record<string, unknown>;
/** An invented pool id: `poolId(7)`. */
export const poolId = (n: number): string => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
export function rawYieldRow(n: number, overrides: RawYieldRow = {}): RawYieldRow {
  return { chain: 'Ethereum', project: 'example-lend', symbol: 'USDC', tvlUsd: 5_000_000, apyBase: 4.25, apyReward: null, apy: 4.25, rewardTokens: null, pool: poolId(n), apyPct1D: 0.1, apyPct7D: null,
    apyPct30D: null, stablecoin: true, ilRisk: 'no', exposure: 'single', predictions: { predictedClass: null, predictedProbability: null, binnedConfidence: null }, poolMeta: null, mu: 4, sigma: 0.1,
    count: 100, outlier: false, underlyingTokens: ['0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48'], il7d: null, apyBase7d: null, apyMean30d: 4.1, volumeUsd1d: null, volumeUsd7d: null,
    apyBaseInception: null, ...overrides };
}
export const rawYieldList = (rows: readonly RawYieldRow[]): { status: string; data: readonly RawYieldRow[] } => ({ status: 'success', data: rows });
export const YIELD_TOKENS = Object.freeze({
  ethereumUsdc: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', ethereumWeth: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2', ethereumGho: '0x40D16FC0246aD3160Ccc09B8D0D3A2cD28aE6C2f',
  baseUsdc: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', baseWeth: '0x4200000000000000000000000000000000000006', arbitrumUsdc: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831',
  arbitrumUsdce: '0xFF970A61A04b1cA14834A43f5dE4533eBDDB5CC8', arbitrumUsdt: '0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9', sol: 'So11111111111111111111111111111111111111112',
  solanaUsdc: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', solanaUsdt: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', nativeEvm: '0x0000000000000000000000000000000000000000' });
/** The invented list most tests use: one row per case FloFi has to tell apart. */
export const YIELD_ROWS = Object.freeze({
  aaveBaseUsdc: rawYieldRow(1, { chain: 'Base', project: 'aave-v3', underlyingTokens: [YIELD_TOKENS.baseUsdc], apy: 3.91234, apyBase: 3.41234, apyReward: 0.5, apyMean30d: 3.6, tvlUsd: 21_000_000 }),
  aaveUmbrella: rawYieldRow(2, { project: 'aave-v3', poolMeta: 'Umbrella', apy: 6.5 }),
  aavePrimeWeth: rawYieldRow(3, { project: 'aave-v3', symbol: 'WETH', poolMeta: 'Prime Instance', underlyingTokens: [YIELD_TOKENS.ethereumWeth], stablecoin: false, apy: 1.9 }),
  savingsGho: rawYieldRow(4, { project: 'aave-v3', symbol: 'SGHO', underlyingTokens: [YIELD_TOKENS.ethereumGho], apy: 5.5 }),
  gho: rawYieldRow(5, { project: 'aave-v3', symbol: 'GHO', underlyingTokens: [YIELD_TOKENS.ethereumGho], apy: 0, apyBase: 0, tvlUsd: 900_000 }),
  aaveArbitrumUsdt: rawYieldRow(6, { chain: 'Arbitrum', project: 'aave-v3', symbol: 'USD₮0', underlyingTokens: [YIELD_TOKENS.arbitrumUsdt], apy: 2.75 }),
  aaveArbitrumUsdce: rawYieldRow(7, { chain: 'Arbitrum', project: 'aave-v3', symbol: 'USDC', underlyingTokens: [YIELD_TOKENS.arbitrumUsdce], apy: 0.6, tvlUsd: 40_000 }),
  kaminoMainUsdc: rawYieldRow(8, { chain: 'Solana', project: 'kamino-lend', poolMeta: 'SOL/BTC Market', underlyingTokens: [YIELD_TOKENS.solanaUsdc], apy: 5.05, apyBase: 4.8, apyReward: 0.25 }),
  kaminoOther: rawYieldRow(9, { chain: 'Solana', project: 'kamino-lend', poolMeta: 'Example Market', underlyingTokens: [YIELD_TOKENS.solanaUsdc], apy: 11.4 }),
  jupiterEarnSol: rawYieldRow(10, { chain: 'Solana', project: 'jupiter-lend', symbol: 'WSOL', poolMeta: 'Earn', underlyingTokens: [YIELD_TOKENS.sol], stablecoin: false, apy: 3.3 }),
  jupiterVault: rawYieldRow(11, { chain: 'Solana', project: 'jupiter-lend', symbol: 'WSOL', poolMeta: 'WSOL/USDC', underlyingTokens: [YIELD_TOKENS.sol], stablecoin: false, apy: 3.3 }),
  uniswapBase: rawYieldRow(12, { chain: 'Base', project: 'uniswap-v3', symbol: 'WETH-USDC', poolMeta: '0.05%', exposure: 'multi', ilRisk: 'yes', stablecoin: false, apy: 14.2, apyBase: 14.2,
    underlyingTokens: [YIELD_TOKENS.baseWeth, YIELD_TOKENS.baseUsdc.toLowerCase()] }),
  uniswapOddFee: rawYieldRow(13, { chain: 'Base', project: 'uniswap-v3', symbol: 'WETH-USDC', poolMeta: '0.03%', exposure: 'multi', ilRisk: 'yes', stablecoin: false,
    underlyingTokens: [YIELD_TOKENS.baseWeth, YIELD_TOKENS.baseUsdc] }),
  orcaSolUsdc: rawYieldRow(14, { chain: 'Solana', project: 'orca-dex', symbol: 'SOL-USDC', exposure: 'multi', ilRisk: 'yes', stablecoin: false, apy: 40, underlyingTokens: [YIELD_TOKENS.sol, YIELD_TOKENS.solanaUsdc] }),
  morphoBaseUsdc: rawYieldRow(15, { chain: 'Base', project: 'morpho-blue', underlyingTokens: [YIELD_TOKENS.baseUsdc], apy: 6.1, apyBase: 2.1, apyReward: 4, tvlUsd: 800_000 }),
  spike: rawYieldRow(16, { chain: 'Robinhood Chain', project: 'example-vault', underlyingTokens: ['0x1111111111111111111111111111111111111111'], symbol: 'EXV', apy: 310.5, apyBase: 310.5, apyMean30d: 22.5 }),
  lidoEth: rawYieldRow(17, { project: 'lido', symbol: 'STETH', underlyingTokens: [YIELD_TOKENS.nativeEvm], stablecoin: false, apy: 2.8, apyBase: 2.8, tvlUsd: 9_000_000_000 }),
});
export const rawYieldPoint = (timestamp: string, apy: number | null, overrides: RawYieldRow = {}): RawYieldRow => ({ timestamp, tvlUsd: 20_000_000, apy, apyBase: apy, apyReward: null, il7d: null,
  apyBase7d: null, pricePerShare: null, ...overrides });
