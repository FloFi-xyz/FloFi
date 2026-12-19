// SPDX-License-Identifier: AGPL-3.0-only
import type { WalletPrincipal } from './session-principal.ts';

/** A wallet address the caller names, as a principal (EVM lower-cased), or null when it is not a wallet address. Proves nothing about it. */
export function walletPrincipalOf(address: unknown): WalletPrincipal | null {
  if (typeof address !== 'string') return null;
  if (/^0x[0-9a-fA-F]{40}$/.test(address)) return { namespace: 'eip155', address: address.toLowerCase() };
  return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address) ? { namespace: 'solana', address } : null;
}
