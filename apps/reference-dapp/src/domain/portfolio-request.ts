// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (A07): the question a page asks its own server about the person's portfolio (`WebPortfolioRequest`), built in one place for the Portfolio
 * page and the chat. Pure. The Bitcoin wallet is one FloFi's server listed for this account; its session token goes only to that server, which proves the address with it.
 */
import type { WebPortfolioRequest } from './portfolio-snapshot.ts';

/** The account's Bitcoin wallets as its server lists them: the one a snapshot reads (an external wallet first, as it is the one that can sign), and how many are left out. */
export function bitcoinToRead(list: { readonly external: string | null; readonly embedded: readonly string[] }): { readonly address: string | null; readonly others: number } {
  const held = [...new Set([...list.external ? [list.external] : [], ...list.embedded])];
  return { address: held[0] ?? null, others: Math.max(0, held.length - 1) };
}
export const portfolioRequest = (wallets: { readonly evm: string | null; readonly solana: string | null }, bitcoin: { readonly address: string | null; readonly session: string | null } | null = null): WebPortfolioRequest =>
  ({ evm: wallets.evm, solana: wallets.solana, bitcoin: bitcoin?.address ?? null, accessToken: bitcoin?.address ? bitcoin.session : null });
