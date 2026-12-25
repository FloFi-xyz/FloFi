// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Which Bitcoin addresses the signed-in FloFi account has proven in this browser (server-only; never a Server Action module).
 *
 *  - An external address (UniSat, Xverse or Leather): a signed-message proof sealed in an HttpOnly cookie bound to this account session and domain,
 *    with the wallet and the key that proved it, and — once optional schema 41 is active — the account's durable link (an address linked elsewhere
 *    hides the cookie's address). BUILD-BITCOIN-WALLET-005: the link of a `3…` or `bc1p…` address needs optional schema 49; until then its proof
 *    lasts as long as this browser's session, as every proof did before schema 41.
 *  - A FloFi (Privy) embedded Bitcoin wallet: listed by Privy for the verified access token of this account's Privy user.
 *
 * The account is always the verified session's, never an argument.
 */
import { cookies } from 'next/headers';
import { parseBitcoinAddress } from '@defi-workflow-engine/workflow-contracts';
import { accountHost, currentAccountSession, type AccountHost } from '../../accounts/account-host';
import { BITCOIN_WALLET_COOKIE, readBitcoinWalletSession, type AccountSessionToken, type BitcoinWalletSession } from '../../accounts/account-session';
import { isBitcoinOwnerAddress } from './owner-script';
import { requestOrigin } from '../session-principal';
import { sessionCookieName } from '../session-cookie';

const fail = (code: string): never => { throw new Error(code); };
export type BitcoinWalletKind = BitcoinWalletSession['wallet'] | 'FLOFI_EMBEDDED';
export type ProvenBitcoinWallet = { readonly accountId: string; readonly address: string; readonly wallet: BitcoinWalletKind; readonly publicKey: string | null };

export async function signedInAccount(): Promise<{ host: AccountHost; session: AccountSessionToken }> {
  // The same codes as the account actions: an unreachable account store is ACCOUNTS_UNAVAILABLE, a deployment without accounts ACCOUNTS_NOT_CONFIGURED.
  const host = await accountHost().catch((error: unknown) => { throw new Error('ACCOUNTS_UNAVAILABLE', { cause: error }); }) ?? fail('ACCOUNTS_NOT_CONFIGURED');
  const session = await currentAccountSession(host);
  return session ? { host, session } : fail('ACCOUNT_SESSION_REQUIRED');
}

/** The external address proven in this browser for this account, the wallet that holds it, and whether the account has a durable link. */
export async function externalBitcoinWallet(host: AccountHost, session: AccountSessionToken): Promise<{ readonly address: string | null; readonly linked: boolean;
  readonly wallet: BitcoinWalletSession['wallet'] | null; readonly publicKey: string | null }> {
  const { domain, secure } = await requestOrigin();
  const cookie = (await cookies()).get(sessionCookieName(BITCOIN_WALLET_COOKIE, secure))?.value;
  const proven = readBitcoinWalletSession(process.env, session, domain, cookie, new Date());
  const link = await host.store.bitcoinWalletLink(session.accountId);
  // An address the link table cannot hold yet is nobody's durable link, so its own proof decides, as before schema 41.
  const held = proven !== null && (link === null || link.address === proven.address || !await host.store.bitcoinWalletLinkable(proven.address));
  return { address: held ? proven.address : null, wallet: held ? proven.wallet : null, publicKey: held ? proven.publicKey : null, linked: held || Boolean(link?.address) };
}

/** The proven payment address and its wallet, or a closed refusal. */
export async function provenBitcoinWallet(accessToken: string | null, address: unknown): Promise<ProvenBitcoinWallet> {
  const wallet = parseBitcoinAddress(address);
  if (!wallet || !isBitcoinOwnerAddress(wallet.address)) return fail('BITCOIN_WALLET_ADDRESS_UNSUPPORTED');
  const { host, session } = await signedInAccount(), external = await externalBitcoinWallet(host, session);
  if (external.address === wallet.address) return { accountId: session.accountId, address: wallet.address, wallet: external.wallet!, publicKey: external.publicKey };
  if (accessToken && (await host.service.ownedBitcoinWallets(session, accessToken)).includes(wallet.address))
    return { accountId: session.accountId, address: wallet.address, wallet: 'FLOFI_EMBEDDED', publicKey: null };
  return fail('BITCOIN_WALLET_PROOF_REQUIRED');
}
