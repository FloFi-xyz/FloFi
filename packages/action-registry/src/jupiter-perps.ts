// SPDX-License-Identifier: Apache-2.0
import { JUPITER_SOLANA_MAINNET, SOLANA_MAINNET_TOKENS } from './jupiter-solana.js';
/**
 * BUILD-FLOFI-JUPITER-PERPS-HACKATHON-001: Jupiter Perpetuals on Solana mainnet-beta, through the official Perps API.
 *
 * Sources (checked 2026-12-08): https://perps-api.jup.ag/v2/docs (the OpenAPI document is also served at /v1/docs and names `/v1` as its
 * server, but only `/v2` accepts the documented request bodies; `/v1` asks for a different, undocumented body), the official CLI
 * https://github.com/jup-ag/cli (src/clients/PerpsClient.ts @ d8d7386: `https://perps-api.jup.ag/v2`, no API key) and
 * https://developers.jup.ag/. The API needs no credential for these endpoints.
 *
 * Integration method: `POST /positions/increase` and `POST /positions/decrease` return a v0 transaction that Jupiter's API signer has already
 * signed; the owner signs it and it is submitted ONLY through `POST /transaction/execute`, where Jupiter's keeper adds the last signature and
 * broadcasts. The position change is atomic in that one transaction (`instant_increase_position` / `instant_decrease_position2`); there is no
 * separate keeper fill for a market order. `GET /positions` lists a wallet's open positions.
 *
 * Read from mainnet-beta at slot 478,992,749: the program is executable (BPF upgradeable); the pool, the four custodies (Anchor `Custody`,
 * 2,000 bytes: pool @8, mint @40, token account @72, decimals @104, Doves price account @384) and the PDAs below are owned by the program
 * and hold the listed relations. A position is the PDA ['position', owner, pool, custody, collateralCustody, side]: ONE position per wallet,
 * market and side, so opening again on the same market and side increases the existing position.
 *
 * Protocol rules (the API enforces them; FloFi adds no limit of its own): new positions need at least 10 USD of collateral; leverage from
 * 1.1x up to the market's maximum; a long is collateralised by the market token (USDC input is swapped inside the same transaction by
 * `instant_increase_position_pre_swap`), a short by USDC. Closing a long to USDC swaps the collateral back inside the same transaction
 * (`swap_with_token_ledger`); the API builds that swap with no on-chain minimum output (the pool prices it from the same oracle), so FloFi
 * checks the proceeds in simulation before the owner signs and again when it reconciles.
 */
export type JupiterPerpsAsset = 'SOL' | 'BTC' | 'ETH';
export type JupiterPerpsSide = 'long' | 'short';
export type JupiterPerpsCustody = { readonly symbol: JupiterPerpsAsset | 'USDC'; readonly custody: string; readonly mint: string; readonly decimals: number;
  readonly dovesPrice: string; readonly tokenAccount: string };
export type JupiterPerpsMarket = { readonly asset: JupiterPerpsAsset; readonly label: string; readonly custody: JupiterPerpsCustody };

const custody = (symbol: JupiterPerpsCustody['symbol'], address: string, mint: string, decimals: number, dovesPrice: string, tokenAccount: string): JupiterPerpsCustody =>
  Object.freeze({ symbol, custody: address, mint, decimals, dovesPrice, tokenAccount });
const SOL = custody('SOL', '7xS2gz2bTp3fwCC7knJvUWTEU9Tycczu6VhJYKgi1wdz', SOLANA_MAINNET_TOKENS.SOL.mint, 9,
  'FYq2BWQ1V5P1WFBqr3qB2Kb5yHVvSv7upzKodgQE5zXh', 'BUvduFTd2sWFagCunBPLupG8fBTJqweLw9DuhruNFSCm');
const BTC = custody('BTC', '5Pv3gM9JrFFH883SWAhvJC9RPYmo8UNxuFtv5bMMALkm', '3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh', 8,
  'hUqAT1KQ7eW1i6Csp9CXYtpPfSAvi835V7wKi5fRfmC', 'FgpXg2J3TzSs7w3WGYYE7aWePdrxBVLCXSxmAKnCZNtZ');
const ETH = custody('ETH', 'AQCGyheWPLeo6Qp9WpYS9m3Qj479t7R636N9ey1rEjEn', '7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs', 8,
  'AFZnHPzy4mvVCffrVwhewHbFc93uTHvDSFrVH7GtfXF1', 'Bgarxg65CEjN3kosjCW5Du3wEqvV3dpCGDR3a2HRQsYJ');
const USDC = custody('USDC', 'G18jKKXQwBbrHeiK3C9MRXhkHsLHf7XgCSisykV46EZa', SOLANA_MAINNET_TOKENS.USDC.mint, 6,
  '6Jp2xZUTWdDD2ZyUPRzeMdc6AFQ5K3pFgZxk2EijfjnM', 'WzWUoCmtVv7eqAbU3BfKPU3fhLP6CXR8NCJH78UK9VS');
const market = (c: JupiterPerpsCustody): JupiterPerpsMarket => Object.freeze({ asset: c.symbol as JupiterPerpsAsset, label: `${c.symbol}-PERP`, custody: c });

export const JUPITER_PERPS_MAINNET = Object.freeze({
  network: 'Solana', cluster: 'mainnet-beta', chain: JUPITER_SOLANA_MAINNET.chain, walletChain: 'solana:mainnet', genesisHash: JUPITER_SOLANA_MAINNET.genesisHash,
  protocol: 'jupiter-perps', adapterId: 'jupiter.perps', providerLabel: 'Jupiter Perps', flow: 'jupiter-perps', idPrefix: 'jperp', codePrefix: 'JUPITER_PERPS',
  environment: 'MAINNET', provenance: 'PUBLIC_MAINNET', executedEvidence: 'PUBLIC_EXECUTED', bundleEnvironment: 'MAINNET_EXECUTED', realFunds: true, rpc: JUPITER_SOLANA_MAINNET.rpc, explorer: JUPITER_SOLANA_MAINNET.explorer,
  api: 'https://perps-api.jup.ag/v2',
  endpoints: Object.freeze({ increase: '/positions/increase', decrease: '/positions/decrease', positions: '/positions', execute: '/transaction/execute' }),
  /** The `action` of `POST /transaction/execute` for each operation (official CLI). */
  executeActions: Object.freeze({ open: 'increase-position', close: 'decrease-position' }),
  officialSources: Object.freeze(['https://perps-api.jup.ag/v2/docs', 'https://github.com/jup-ag/cli/blob/main/docs/perps.md', 'https://developers.jup.ag/']),
  programs: Object.freeze({
    perps: 'PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu', doves: 'DoVEsk76QybCEHQGzkvYPWLQu9gzNoZZZt3TPiL597e',
    ed25519: 'Ed25519SigVerify111111111111111111111111111', token: JUPITER_SOLANA_MAINNET.programs.token,
    associatedToken: JUPITER_SOLANA_MAINNET.programs.associatedToken, system: JUPITER_SOLANA_MAINNET.programs.system,
    computeBudget: JUPITER_SOLANA_MAINNET.programs.computeBudget, instructionsSysvar: 'Sysvar1nstructions1111111111111111111111111',
    addressLookupTable: 'AddressLookupTab1e1111111111111111111111111' }),
  /** PDAs of the program: ['perpetuals'], ['transfer_authority'], ['__event_authority']; the JLP pool is ['pool', 'Pool']. */
  perpetuals: 'H4ND9aYttUVLFmNypZqLjZ52FYiGvdEB45GmwNoKEjTj', transferAuthority: 'AVzP2GeRmqGphJsMxWoqjpUifPpCret7LqWhD8NWQK49',
  eventAuthority: '37hJBDnntwqhGbK7L6M1bLyvccj4u55CCUiLPdYkiqBN', pool: '5BUwFW4nRbftYTDMbgxykoFWqWHPzahFSNAaaaJtVKsq',
  /**
   * The Perps API signer: it signs every transaction the API builds (its signature arrives already in place and is verified before the owner
   * is asked to sign). The keeper that co-signs at `/transaction/execute` is the program's concern and is never pinned here.
   */
  apiSigner: 'perpSnt3NivMdD5DRFc7VmW6x7PuvQJGNyDTL74mEYx',
  /** Anchor discriminators sha256('global:<name>')[0..8] (hex): the only Perps instructions a reviewed transaction may carry. */
  instructions: Object.freeze({ instantIncreasePosition: 'a47e44b6dfa640b7', instantIncreasePositionPreSwap: 'c52656a5c71726ea',
    setTokenLedger: 'e455b9704e4f4d02', instantDecreasePosition2: 'a2bfc83e8b3eb011', swapWithTokenLedger: '8b8deec529d3ac13' }),
  /** Anchor `Position` (sha256('account:Position')[0..8]): owner @8, pool @40, custody @72, collateralCustody @104, openTime @136, updateTime @144,
   *  side @152 (1 long, 2 short), price @153, sizeUsd @161, collateralUsd @169 (USD values with 6 decimals). */
  positionAccount: Object.freeze({ discriminator: 'aabc8fe47a40f7d0', minimumSize: 210 }),
  usdDecimals: 6,
  collateral: USDC,
  markets: Object.freeze([market(SOL), market(BTC), market(ETH)]) as readonly JupiterPerpsMarket[],
  /** Slippage on the mark price, in basis points: the API's and the official CLI's default (2%); the owner may pick any value in the range. */
  defaultSlippageBps: 200, minimumSlippageBps: 1, maximumSlippageBps: 1000,
  /** The owner's acceptance of the reviewed terms holds this long; the transaction itself is rebuilt at Sign (its blockhash lives about 30 s). */
  reviewTtlSeconds: 60,
  /**
   * Bounds FloFi puts on a transaction the API built before the owner is asked to sign it (they bound cost and staleness, never the trade):
   * three signatures (owner, keeper, API signer) at the base fee; a ceiling on the priority fee and on the SOL the owner may fund for
   * accounts; how far the on-chain price limit may sit from the quoted price beyond the owner's slippage (the API prices its limit from the
   * mark price, the quote from the average fill price); the least the in-transaction USDC swap of a long may return, as a share of the input
   * at the quoted price; how old the API's request timestamp may be; and how long the owner has to sign a transaction once it is built
   * (its blockhash is good for about 30 s and Jupiter refuses a request older than 45 s).
   */
  signatures: 3, baseFeeLamports: '5000', maximumComputeUnits: 1_400_000, maximumPriorityFeeLamports: '5000000', maximumAccountRentLamports: '10000000',
  priceLimitToleranceBps: 50, preSwapMinimumValueBps: 9000, requestTimeToleranceSeconds: 120, signWindowSeconds: 25,
  explorerTx: (signature: string) => `${JUPITER_SOLANA_MAINNET.explorer}/tx/${signature}`,
  explorerAccount: (address: string) => `${JUPITER_SOLANA_MAINNET.explorer}/account/${address}`,
});
export type JupiterPerpsProfile = typeof JUPITER_PERPS_MAINNET;
export const JUPITER_PERPS_ASSETS: readonly JupiterPerpsAsset[] = Object.freeze(['SOL', 'BTC', 'ETH']);
export function jupiterPerpsMarket(asset: string): JupiterPerpsMarket | null {
  return JUPITER_PERPS_MAINNET.markets.find(m => m.asset === asset) ?? null;
}
export function jupiterPerpsMarketByCustody(address: string): JupiterPerpsMarket | null {
  return JUPITER_PERPS_MAINNET.markets.find(m => m.custody.custody === address) ?? null;
}
/** The custody that collateralises a position: the market token for a long, USDC for a short. */
export function jupiterPerpsCollateralCustody(marketOf: JupiterPerpsMarket, side: JupiterPerpsSide): JupiterPerpsCustody {
  return side === 'long' ? marketOf.custody : JUPITER_PERPS_MAINNET.collateral;
}
