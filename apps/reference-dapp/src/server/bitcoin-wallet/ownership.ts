// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Which Bitcoin addresses the signed-in FloFi account has proven in this browser (server-only; never a Server Action module).
 *
 *  - An external UniSat address: a signed-message proof sealed in an HttpOnly cookie bound to this account session and domain, and — once optional
 *    schema 41 is active — the account's durable link (an address linked elsewhere hides the cookie's address).
 *  - A FloFi (Privy) embedded Bitcoin wallet: listed by Privy for the verified access token of this account's Privy user.
 *
 * The account is always the verified session's, never an argument.
 */
import { cookies } from 'next/headers';
import { parseBitcoinAddress } from '@defi-workflow-engine/workflow-contracts';
import { accountHost, currentAccountSession, type AccountHost } from '../../accounts/account-host';
import { BITCOIN_WALLET_COOKIE, readBitcoinWalletSession, type AccountSessionToken } from '../../accounts/account-session';
import { requestOrigin } from '../session-principal';
import { sessionCookieName } from '../session-cookie';
import { withFlightProductAccess } from '../flight-access';

const fail = (code: string): never => { throw new Error(code); };
export type BitcoinWalletKind = 'UNISAT' | 'FLOFI_EMBEDDED';
export type ProvenBitcoinWallet = { readonly accountId: string; readonly address: string; readonly wallet: BitcoinWalletKind };

export async function signedInAccount(): Promise<{ host: AccountHost; session: AccountSessionToken }> {
  // The same codes as the account actions: an unreachable account store is ACCOUNTS_UNAVAILABLE, a deployment without accounts ACCOUNTS_NOT_CONFIGURED.
  const host = await accountHost().catch((error: unknown) => { throw new Error('ACCOUNTS_UNAVAILABLE', { cause: error }); }) ?? fail('ACCOUNTS_NOT_CONFIGURED');
  const session = await currentAccountSession(host);
  return session ? { host, session } : fail('ACCOUNT_SESSION_REQUIRED');
}

/** The external (UniSat) address proven in this browser for this account, and whether the account has a durable link. */
export async function externalBitcoinWallet(host: AccountHost, session: AccountSessionToken): Promise<{ readonly address: string | null; readonly linked: boolean }> {
  const { domain, secure } = await requestOrigin();
  const cookie = (await cookies()).get(sessionCookieName(BITCOIN_WALLET_COOKIE, secure))?.value;
  const address = readBitcoinWalletSession(process.env, session, domain, cookie, new Date());
  const link = await host.store.bitcoinWalletLink(session.accountId);
  return { address: link === null || link.address === address ? address : null, linked: Boolean(link === null ? address : link.address) };
}

/** The proven Native SegWit address and its wallet kind, or a closed refusal. Follows the product's access gate. */
export async function provenBitcoinWallet(accessToken: string | null, address: unknown): Promise<ProvenBitcoinWallet> {
  await withFlightProductAccess(async () => undefined);
  const wallet = parseBitcoinAddress(address);
  if (wallet?.type !== 'P2WPKH') return fail('BITCOIN_WALLET_ADDRESS_UNSUPPORTED');
  const { host, session } = await signedInAccount();
  if ((await externalBitcoinWallet(host, session)).address === wallet.address) return { accountId: session.accountId, address: wallet.address, wallet: 'UNISAT' };
  if (accessToken && (await host.service.ownedBitcoinWallets(session, accessToken)).includes(wallet.address))
    return { accountId: session.accountId, address: wallet.address, wallet: 'FLOFI_EMBEDDED' };
  return fail('BITCOIN_WALLET_PROOF_REQUIRED');
}
