// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-SOLANA-003 (ADR-0014): asks the owner's own wallet for one step of a plan. Another wallet gets every transaction in one request (Phantom and Solflare show them on one screen); FloFi Wallet
 * asks for each one. What comes back is checked by the server against what it asked for, byte for byte.
 */
import type { WorkflowOwner } from '../domain/saved-workflow';
import { connectSolanaWallet, signAllWithSolanaWallet, type SolanaSession } from '../wallet/solana-wallet';
import { walletPreference } from '../wallet/wallet-registry';

const CODE = /^[A-Z][A-Z0-9_]{2,80}$/;
export const failureOf = (cause: unknown): string => {
  const { code, message } = (cause ?? {}) as { code?: unknown; message?: unknown };
  if (code === 4001 || typeof message === 'string' && /reject|denied|cancel/i.test(message)) return 'WALLET_REQUEST_REJECTED';
  return typeof message === 'string' && CODE.test(message) ? message : 'SCHEDULED_PAYMENT_WALLET_FAILED';
};
export async function signPlanStep(owner: WorkflowOwner, planId: string, transactions: readonly string[], shared: SolanaSession | null, progress: (done: number) => void): Promise<string[]> {
  let session = shared?.account.address === owner.address && shared.chain === 'solana:mainnet' ? shared : null;
  if (!session) { const chosen = walletPreference().solana; if (chosen) session = await connectSolanaWallet(chosen, 'solana:mainnet', 'SCHEDULED_PAYMENT'); }
  if (!session || session.account.address !== owner.address) throw new Error('SOLANA_WALLET_SESSION_REQUIRED');
  if (!('isFloFiWallet' in session.wallet)) return signAllWithSolanaWallet(session, transactions, 'SCHEDULED_PAYMENT', undefined, 12);
  const { signScheduledTransaction } = await import('../wallet/flofi-privy-signer'), signed: string[] = [];
  for (const transaction of transactions) { signed.push(await signScheduledTransaction(owner.address, planId, transaction)); progress(signed.length); }
  return signed;
}
