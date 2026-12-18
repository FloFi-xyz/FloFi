// SPDX-License-Identifier: Apache-2.0
/**
 * BUILD-NORA-001: the canonical identity of Nora Finance's BRS (Brazilian Real Stablecoin) on the networks FloFi supports for it.
 *
 * Source of truth: Nora's Addresses page (https://docs.nora.finance/integrate/addresses) and BRS token page
 * (https://docs.nora.finance/integrate/core-concepts/brs-token), read 2026-12-18. One BRS is denominated in one Brazilian real (BRL), never in
 * US dollars; it has 6 decimals on every chain. Production identities only: the sandbox mint/contract (devnet, Sepolia, Base Sepolia) is a
 * different asset and is never registered. The same EVM address on any other chain is not Nora's BRS; Polygon and Optimism are outside
 * FloFi's supported BRS networks.
 *
 * Mainnet evidence (read-only, 2026-12-18): the Solana mint is owned by the classic SPL Token program (`TokenkegQ…`) with 6 decimals and a
 * freeze authority (Nora's Squads vault), per Jupiter's token API. Nora states that ordinary transfers between holders are not restricted;
 * only Nora mints and burns require a whitelister grant, which FloFi never performs. The Jupiter swap path reads the BRS mint (owner program,
 * initialization, decimals) from the chain before any route; every execution path reads balances and token accounts on chain.
 *
 * This module only names the asset. It is not a price, a peg, a redemption promise or a statement of liquidity, and listing BRS here does
 * not make any route executable: swaps, transfers and valuation each prove themselves from live provider state.
 */
export const NORA_BRS_SOURCE = Object.freeze({ provider: 'nora.addresses', url: 'https://docs.nora.finance/integrate/addresses',
  token: 'https://docs.nora.finance/integrate/core-concepts/brs-token', checkedAt: '2026-12-18' });
/** The fiat currencies FloFi knows a registered stablecoin is denominated in. */
export type StablecoinCurrency = 'USD' | 'BRL';
export const NORA_BRS = Object.freeze({
  symbol: 'BRS', name: 'Brazilian Real Stablecoin', decimals: 6, currency: 'BRL' as StablecoinCurrency, issuer: 'Nora Finance',
  /** Solana mainnet-beta SPL mint (classic SPL Token program). */
  solana: Object.freeze({ chain: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', mint: 'BRSxQRUaGswjLs7ewcH7uXj3r7SgmfKSSLLXyCKHZtUo',
    tokenProgram: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA' }),
  /** Upgradeable ERC-20 proxy, the same address on Ethereum and Base mainnet (lower-case, as every FloFi catalog stores it). */
  evm: Object.freeze({ 'eip155:1': '0x0000006238e3c7797ae71827da303560bae1b125', 'eip155:8453': '0x0000006238e3c7797ae71827da303560bae1b125' } as Readonly<Record<string, string>>),
  /** Display metadata Nora publishes; not identity evidence. */
  logo: 'https://static.nora.finance/brs/icon.png',
});
/** The networks FloFi registers BRS on. */
export const NORA_BRS_CHAINS: readonly string[] = Object.freeze([NORA_BRS.solana.chain, ...Object.keys(NORA_BRS.evm)]);

/** Whether (chain, address, decimals) is exactly Nora's BRS. A symbol or a name never proves it; EVM addresses compare lower-cased. */
export function isNoraBrs(chain: string, address: string | null | undefined, decimals?: number): boolean {
  if (typeof address !== 'string' || (decimals !== undefined && decimals !== NORA_BRS.decimals)) return false;
  if (chain === NORA_BRS.solana.chain) return address === NORA_BRS.solana.mint;
  const evm = NORA_BRS.evm[chain];
  return evm !== undefined && address.toLowerCase() === evm;
}
/**
 * The fiat currency of a registered, non-USD stablecoin identity (today: BRS → BRL), or null. USD stablecoins keep their existing issuer
 * checks (`canonicalStablecoin` in the app); this never infers a currency from a symbol.
 */
export function registeredStablecoinCurrency(chain: string, address: string | null | undefined, decimals?: number): StablecoinCurrency | null {
  return isNoraBrs(chain, address, decimals) ? NORA_BRS.currency : null;
}
