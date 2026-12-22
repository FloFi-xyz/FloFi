// SPDX-License-Identifier: AGPL-3.0-only
'use server';
import { cloakBuildRevision, cloakWebEnabled } from './build-gate';
import { currentConversationScope } from '../server/conversation-scope';

/**
 * The schema private mode needs: its own account store (`privacy_journal`) and the flight follow-ups it converged with, whichever of the two the owner
 * applied first (docs/deploy/SCHEMA-COMPATIBILITY.md, section 39). BUILD-FLOFI-PRODUCT-FIX-009 (P05): the gate asked for "the newest migration is 46",
 * so applying the unrelated certified 0047 closed private mode for every account and wallet, and no retry could reopen it.
 */
const CONVERGED = 46;

// Production requires convergence before unlocking, even if an operator enables the switch on a still-compatible schema 45.
async function available() {
  const env = process.env;
  if (!cloakWebEnabled(env) || !process.env.FLOFI_CLOAK_REVISION ||
      process.env.FLOFI_CLOAK_REVISION !== cloakBuildRevision(env)) return false;
  if (env.VERCEL_ENV !== 'production') return true;
  try {
    const { requestOrigin } = await import('../server/session-principal');
    if ((await requestOrigin()).uri !== env.FLOFI_PUBLIC_ORIGIN) return false;
    const [{ platformStateHost }, { assertSchemaCompatible, SHIPPED_MIGRATIONS }] = await Promise.all([import('../server/platform-state-host'), import('@defi-workflow-engine/cloud-runtime')]);
    const { db } = await platformStateHost();
    // The pool checks the whole history once, when it opens, and is then kept: checked here on every request, one this build does not certify closes
    // private mode at once. A certified history that long holds both migrations.
    if ((await assertSchemaCompatible(db, SHIPPED_MIGRATIONS)).version < CONVERGED) return false;
    const { rows } = await db.query<{ present: boolean }>(`SELECT to_regclass('flofi_account_privacy_records') IS NOT NULL AS present`);
    return rows[0]?.present === true;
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
