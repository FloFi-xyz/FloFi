// SPDX-License-Identifier: Apache-2.0
import { isSolanaPublicKey } from '@defi-workflow-engine/workflow-contracts';
import { JUPITER_SOLANA_MAINNET, SOLANA_MAINNET_TOKENS } from './jupiter-solana.js';
import { ORCA_WHIRLPOOLS_DEVNET, SOLANA_DEVNET_TOKENS } from './solana-devnet.js';

/**
 * The canonical swap's Solana runtimes. The semantic action is identical; only the cluster, asset identity and
 * provider differ. Mainnet routes through Jupiter; Devnet executes against Orca Whirlpools with valueless test tokens.
 */
export type SolanaSwapToken = { readonly symbol: string; readonly label?: string; readonly mint: string; readonly decimals: number;
  readonly native: boolean; readonly maximumAmount: string };
export type SolanaSwapRuntime = {
  readonly chain: string; readonly cluster: 'mainnet-beta' | 'devnet'; readonly network: 'Solana' | 'Solana Devnet';
  readonly genesisHash: string; readonly walletChain: 'solana:mainnet' | 'solana:devnet';
  readonly protocol: string; readonly adapterId: string; readonly providerLabel: string; readonly providerProgram: string;
  /** Prefix for errors raised by the shared Solana execution core on this runtime. */
  readonly codePrefix: 'JUPITER' | 'DEVNET_SWAP'; readonly idPrefix: 'jupiter' | 'orca';
  readonly environment: 'MAINNET' | 'PUBLIC_TESTNET'; readonly provenance: 'PUBLIC_MAINNET' | 'PUBLIC_DEVNET';
  /** Evidence class of an owner-initiated, reconciled run, and the frozen v1 Evidence Bundle environment it maps to. */
  readonly executedEvidence: 'PUBLIC_EXECUTED' | 'DEVNET_EXECUTED'; readonly bundleEnvironment: 'MAINNET_EXECUTED' | 'TESTNET_EXECUTED';
  readonly realFunds: boolean; readonly maximumSlippageBps: number; readonly baseFeeLamports: string;
  readonly tokens: Readonly<Record<string, SolanaSwapToken>>;
  /**
   * Whether the runtime also swaps a token named only by its exact mint and decimals (CG-005: a token from market data). Such a mint is never
   * trusted as named: Simulate reads it from the chain (classic SPL Token program, initialized, the same decimals) before any route is used.
   */
  readonly unlistedMints: boolean; readonly officialSource: string;
  explorerTx(signature: string): string;
};
export const SOLANA_SWAP_RUNTIMES: readonly SolanaSwapRuntime[] = Object.freeze([
  Object.freeze({ chain: JUPITER_SOLANA_MAINNET.chain, cluster: 'mainnet-beta', network: 'Solana', genesisHash: JUPITER_SOLANA_MAINNET.genesisHash,
    walletChain: 'solana:mainnet', protocol: JUPITER_SOLANA_MAINNET.protocol, adapterId: JUPITER_SOLANA_MAINNET.adapterId, providerLabel: 'Jupiter',
    providerProgram: JUPITER_SOLANA_MAINNET.programs.jupiter, codePrefix: 'JUPITER', idPrefix: 'jupiter', environment: 'MAINNET', provenance: 'PUBLIC_MAINNET',
    executedEvidence: 'PUBLIC_EXECUTED', bundleEnvironment: 'MAINNET_EXECUTED', realFunds: true, maximumSlippageBps: JUPITER_SOLANA_MAINNET.maximumSlippageBps,
    baseFeeLamports: JUPITER_SOLANA_MAINNET.baseFeeLamports, tokens: SOLANA_MAINNET_TOKENS, unlistedMints: true, officialSource: JUPITER_SOLANA_MAINNET.officialSource,
    explorerTx: (signature: string) => `${JUPITER_SOLANA_MAINNET.explorer}/tx/${signature}` }),
  Object.freeze({ chain: ORCA_WHIRLPOOLS_DEVNET.chain, cluster: 'devnet', network: 'Solana Devnet', genesisHash: ORCA_WHIRLPOOLS_DEVNET.genesisHash,
    walletChain: 'solana:devnet', protocol: ORCA_WHIRLPOOLS_DEVNET.protocol, adapterId: ORCA_WHIRLPOOLS_DEVNET.adapterId, providerLabel: ORCA_WHIRLPOOLS_DEVNET.providerLabel,
    providerProgram: ORCA_WHIRLPOOLS_DEVNET.programs.whirlpool, codePrefix: 'DEVNET_SWAP', idPrefix: 'orca', environment: 'PUBLIC_TESTNET', provenance: 'PUBLIC_DEVNET',
    executedEvidence: 'DEVNET_EXECUTED', bundleEnvironment: 'TESTNET_EXECUTED', realFunds: false, maximumSlippageBps: ORCA_WHIRLPOOLS_DEVNET.maximumSlippageBps,
    baseFeeLamports: ORCA_WHIRLPOOLS_DEVNET.baseFeeLamports, tokens: SOLANA_DEVNET_TOKENS, unlistedMints: false, officialSource: ORCA_WHIRLPOOLS_DEVNET.officialSource,
    explorerTx: (signature: string) => `${ORCA_WHIRLPOOLS_DEVNET.explorer}/tx/${signature}?cluster=devnet` }),
] as const);
export function solanaSwapRuntime(chain: string): SolanaSwapRuntime | null {
  return SOLANA_SWAP_RUNTIMES.find(runtime => runtime.chain === chain) ?? null;
}
/** Asset identity is cluster + mint + decimals: the same mint string on another cluster is a different asset. */
export function solanaTokenOn(chain: string, mint: string): SolanaSwapToken | null {
  return Object.values(solanaSwapRuntime(chain)?.tokens ?? {}).find(token => token.mint === mint) ?? null;
}
/** The largest amount an SPL token account holds (u64). */
export const SOLANA_TOKEN_MAXIMUM_AMOUNT = (2n ** 64n - 1n).toString();
/** A short, honest name for a mint that has no listed symbol: its first and last four characters. */
export const solanaMintLabel = (mint: string): string => `${mint.slice(0, 4)}…${mint.slice(-4)}`;
/**
 * The swap token for an exact (mint, decimals) on a runtime: its listed token (same decimals), or, where the runtime takes unlisted mints, that
 * exact mint as named, which Simulate verifies on chain before use. Identity is never resolved by symbol, and a listed mint with other decimals
 * is no token.
 */
export function solanaSwapTokenOn(chain: string, mint: string, decimals: number): SolanaSwapToken | null {
  const runtime = solanaSwapRuntime(chain);
  if (!runtime) return null;
  const listed = Object.values(runtime.tokens).find(token => token.mint === mint);
  if (listed) return listed.decimals === decimals ? listed : null;
  if (!runtime.unlistedMints || !isSolanaPublicKey(mint) || !Number.isSafeInteger(decimals) || decimals < 0 || decimals > 255) return null;
  return Object.freeze({ symbol: solanaMintLabel(mint), mint, decimals, native: false, maximumAmount: SOLANA_TOKEN_MAXIMUM_AMOUNT });
}
