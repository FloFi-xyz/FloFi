// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-FIX-010 (P10): "repeat my last swap". What FloFi says of it: the button under the answer, and the exact request that button stands for. The page reads the activity
 * (`state/last-swap.ts`); no model is told any of it, it only asks for this by a closed field (`show_activity`).
 *
 * The button is an ordinary request in the chat's exact grammar, with its own quote, Review and signature. Nothing here reads, prepares or sends anything.
 */
import { networkIdentity } from './network-registry';
import { DEFAULT_SLIPPAGE } from './slippage-policy';

export type SwapMade = { readonly network: string; readonly from: string; readonly to: string; readonly amount: string };
/** `UNREADABLE`: there is one, and what was swapped cannot be read back. `UNREAD`: the activity could not be read, or not all of it. */
export type LastSwap = { readonly kind: 'MADE'; readonly swap: SwapMade; readonly at: string | null } | { readonly kind: 'UNREADABLE'; readonly at: string | null } | { readonly kind: 'NONE' | 'UNREAD' };
export const SWAP_AMOUNT = /^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/;
export const swapButton = ({ amount, from, to, network }: SwapMade, language: 'EN' | 'PT'): string =>
  language === 'PT' ? `Trocar ${amount.replace('.', ',')} ${from} por ${to} na ${network} de novo` : `Swap ${amount} ${from} to ${to} on ${network} again`;
/** FloFi's own button, exactly as it writes it, as a sentence of the exact grammar (`parseLocalCommand`) and its amount; null for any other words. Never read from what a person types. */
export function swapButtonRequest(text: string): { readonly sentence: string; readonly amount: string } | null {
  const match = /^(?:Swap (\S+) (\S+) to (\S+) on (.+) again|Trocar (\S+) (\S+) por (\S+) na (.+) de novo)$/.exec(text), [written, from, to, network] = match ? match[1] ? match.slice(1, 5) : match.slice(5, 9) : [];
  const amount = match && !match[1] ? written!.replace(',', '.') : written;
  return amount && SWAP_AMOUNT.test(amount) && networkIdentity(network!)?.environment === 'MAINNET' ? { sentence: `swap ${amount} ${from} to ${to} on ${network} slippage ${DEFAULT_SLIPPAGE} bps`, amount } : null;
}
