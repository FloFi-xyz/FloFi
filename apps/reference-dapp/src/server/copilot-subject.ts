// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Paid Web Copilot accepts an existing FloFi account session or a server-verified SIWE/SIWS wallet session.
 * Linked wallets use the account's allowance. This attribution grants access only to paid inference.
 */
import { accountHost, currentAccountSession } from '../accounts/account-host.ts';
import { currentWalletPrincipals, type WalletPrincipal } from './session-principal.ts';

type Env = Readonly<Record<string, string | undefined>>;
export type CopilotSubject = { readonly kind: 'ACCOUNT' | 'WALLET'; readonly subject: string };
export type CopilotSubjectSeams = { readonly account?: () => Promise<string | null>; readonly wallets?: () => Promise<readonly WalletPrincipal[]>;
  readonly holder?: (wallet: WalletPrincipal) => Promise<string | null> };

export async function copilotSubject(env: Env = process.env, seams: CopilotSubjectSeams = {}): Promise<CopilotSubject | null> {
  const host = seams.account && seams.holder ? null : await accountHost(env);
  const account = seams.account ?? (async () => (await currentAccountSession(host, env))?.accountId ?? null);
  const signedIn = await account();
  if (signedIn) return { kind: 'ACCOUNT', subject: `account:${signedIn}` };
  const proven = [...await (seams.wallets ?? currentWalletPrincipals)()].sort((a, b) => a.namespace.localeCompare(b.namespace));
  const wallet = proven[0];
  if (!wallet) return null;
  const holder = seams.holder ?? (async (w: WalletPrincipal) => host ? host.store.soleWalletAccount(w.namespace, w.address) : null);
  // An unlinked EVM session must not hide a linked Solana session. A lookup failure must not create another allowance.
  const accountId = (await Promise.all(proven.map(holder))).find(Boolean);
  return accountId ? { kind: 'ACCOUNT', subject: `account:${accountId}` } : { kind: 'WALLET', subject: `wallet:${wallet.namespace}:${wallet.address}` };
}
