// SPDX-License-Identifier: AGPL-3.0-only
'use server';
import { currentConversationScope } from '../server/conversation-scope';

// This action never accepts wallet material or a user-supplied identity.
export async function currentPrivacyScope() {
  if (process.env.VERCEL_ENV !== 'preview' || process.env.VERCEL_GIT_COMMIT_REF !== 'staging') return null;
  return currentConversationScope();
}

/** Only the proven Solana sign-in wallet or a verified linked wallet of this account can fund a public deposit. */
export async function currentPrivacyWallet(address: string): Promise<boolean> {
  if (process.env.VERCEL_ENV !== 'preview' || process.env.VERCEL_GIT_COMMIT_REF !== 'staging' ||
      typeof address !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)) return false;
  const { currentAccountBootstrap } = await import('../server/conversation-scope');
  const account = await currentAccountBootstrap(process.env, false, true);
  return Boolean(account.conversationScope && (account.loginWallet?.ecosystem === 'solana' && account.loginWallet.address === address ||
    account.credentialsAccount?.account?.wallets.some(wallet => wallet.ecosystem === 'solana' && wallet.address === address)));
}
