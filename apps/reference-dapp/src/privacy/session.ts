// SPDX-License-Identifier: AGPL-3.0-only
'use server';
import { cloakBuildRevision, cloakWebEnabled } from './build-gate';
import { currentConversationScope } from '../server/conversation-scope';

// The platform pool verifies the full certified history on open. Production also requires convergence
// before unlocking, even if an operator enables the switch on a still-compatible schema 45.
async function available() {
  const env = process.env;
  if (!cloakWebEnabled(env) || !process.env.FLOFI_CLOAK_REVISION ||
      process.env.FLOFI_CLOAK_REVISION !== cloakBuildRevision(env)) return false;
  if (env.VERCEL_ENV !== 'production') return true;
  try {
    const { requestOrigin } = await import('../server/session-principal');
    if ((await requestOrigin()).uri !== env.FLOFI_PUBLIC_ORIGIN) return false;
    const { platformStateHost } = await import('../server/platform-state-host');
    const { db } = await platformStateHost();
    const { rows } = await db.query<{ version: number }>(`SELECT version FROM schema_migrations
      WHERE to_regclass('flofi_account_privacy_records') IS NOT NULL ORDER BY version DESC LIMIT 1`);
    return rows[0]?.version === 46;
  } catch { return false; }
}

// This action never accepts wallet material or a user-supplied identity.
export async function currentPrivacyScope() {
  if (!await available()) return null;
  return currentConversationScope();
}

/** Only the proven Solana sign-in wallet or a verified linked wallet of this account can fund a public deposit. */
export async function currentPrivacyWallet(address: string): Promise<boolean> {
  if (!await available() ||
      typeof address !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)) return false;
  // A verified Solana sign-in may be stored only as an identity, even after a later email login.
  // Read the account store's unambiguous ownership set on every gate and RPC check. A connected
  // adapter, a device reference or even a standalone wallet proof cannot link a FloFi account.
  const { accountWalletPrincipals } = await import('../server/history-principals');
  return (await accountWalletPrincipals()).some(wallet => wallet.namespace === 'solana' && wallet.address === address);
}
