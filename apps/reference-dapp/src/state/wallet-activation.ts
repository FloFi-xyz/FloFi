// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * Connecting one exact wallet of the person's list: its saved provider, or the provider of the account wallet (FloFi wallets through FloFi's own provider). Credentials and the chat share this one path.
 * Connecting shares a public address: it signs nothing. An extension that answers with another address is reported, never accepted as the wallet that was asked for.
 */
import type { WalletInventoryEntry } from '../domain/wallet-inventory';
import { evmWalletEntries } from '../wallet/evm-discovery';
import { floFiWalletProviderKey } from '../wallet/flofi-wallet-sync';
import { solanaWalletChoices, type SolanaWalletChain } from '../wallet/solana-wallet';

/** The two sessions that can connect, as their stores offer them. */
export type WalletActivators = {
  readonly evm: { connectWith(choiceId: string): Promise<{ readonly account: string } | null> };
  readonly solana: { connectWith(name: string, chain: SolanaWalletChain): Promise<{ readonly account: { readonly address: string } } | null> };
  readonly solanaChain: SolanaWalletChain;
};
export type ActivationTarget = Pick<WalletInventoryEntry, 'ecosystem' | 'address' | 'designation' | 'providerKey' | 'providerName' | 'saved'>;
/** `LOADING`: the FloFi wallet is not in this page yet. `REFUSED`: the wallet's own store says why, except for Solana (`said`: whether it does). `address`: what the extension connected instead. */
export type ActivationOutcome = { readonly ok: true; readonly address: string }
  | { readonly ok: false; readonly code: 'LOADING' | 'NOT_DETECTED' | 'REFUSED'; readonly providerName: string; readonly said?: true }
  | { readonly ok: false; readonly code: 'OTHER_ADDRESS'; readonly providerName: string; readonly address: string };

export async function activateWallet(entry: ActivationTarget, { evm, solana, solanaChain }: WalletActivators): Promise<ActivationOutcome> {
  const providerKey = entry.saved?.providerKey ?? (entry.designation === 'privy' ? floFiWalletProviderKey(entry.ecosystem, entry.address) : entry.providerKey);
  const providerName = entry.saved?.providerName ?? entry.providerName;
  if (!providerKey) return { ok: false, code: entry.designation === 'privy' ? 'LOADING' : 'NOT_DETECTED', providerName };
  if (entry.ecosystem === 'evm') {
    const found = evmWalletEntries().find(candidate => candidate.choice.key === providerKey);
    if (!found) return { ok: false, code: 'NOT_DETECTED', providerName };
    const session = await evm.connectWith(found.choice.id);
    if (!session) return { ok: false, code: 'REFUSED', providerName, said: true };
    return session.account === entry.address.toLowerCase() ? { ok: true, address: session.account } : { ok: false, code: 'OTHER_ADDRESS', providerName, address: session.account };
  }
  if (!solanaWalletChoices().some(choice => choice.key === providerKey)) return { ok: false, code: 'NOT_DETECTED', providerName };
  const session = await solana.connectWith(providerKey, solanaChain);
  if (!session) return { ok: false, code: 'REFUSED', providerName };
  return session.account.address === entry.address ? { ok: true, address: session.account.address } : { ok: false, code: 'OTHER_ADDRESS', providerName, address: session.account.address };
}
