// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-MARKET-CONTEXT-TELEGRAM-001 (P07): the label a Solana token is SHOWN with, by its exact mint. Presentation only: workflow nodes, quotes,
 * transactions and records keep their exact mint, decimals and amounts; nothing here is read back as identity.
 *
 *  1. a token of FloFi's swap runtime (SOL, USDC, USDT): its own symbol;
 *  2. a mint of the verified token list FloFi loads (Jupiter's verified list, `solana-asset-catalog.ts`): that exact mint's symbol, with its short
 *     mint when another verified token or a runtime token carries the same symbol (a copycat never looks like the token it copies);
 *  3. anything else: the honest short mint (`abcd…wxyz`). A symbol is never guessed from a similar address or an unverified name.
 *
 * The full mint stays available where FloFi already shows identities (the inspector, the Review's details, the explorer link).
 */
import { SOLANA_MAINNET_TOKENS, solanaMintLabel } from '@defi-workflow-engine/action-registry';
import { solanaDisplayAsset, solanaDisplaySymbolCount } from './solana-asset-catalog';

const RUNTIME = Object.values(SOLANA_MAINNET_TOKENS);
const BASE58_MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** The label of a Solana mainnet mint (see above). */
export function solanaTokenDisplayLabel(mint: string): string {
  const listed = RUNTIME.find(token => token.mint === mint);
  if (listed) return listed.symbol;
  const verified = solanaDisplayAsset(mint);
  if (!verified) return solanaMintLabel(mint);
  const shared = solanaDisplaySymbolCount(verified.symbol) > 1 || RUNTIME.some(token => token.symbol.toUpperCase() === verified.symbol.toUpperCase());
  return shared ? `${verified.symbol} (${solanaMintLabel(mint)})` : verified.symbol;
}
/**
 * A symbol as recorded by a quote or a review for the asset `asset` (`solana:<genesis>:<mint>`, `solana:<genesis>/token:<mint>` or a bare mint): when
 * it is FloFi's short-mint stand-in for that exact mint (an unlisted token), the label above; any other symbol is returned unchanged.
 */
export function displaySymbolFor(asset: string | null | undefined, symbol: string): string {
  const mint = asset ? asset.split(/[:/]/).at(-1) ?? '' : '';
  return BASE58_MINT.test(mint) && symbol === solanaMintLabel(mint) ? solanaTokenDisplayLabel(mint) : symbol;
}
