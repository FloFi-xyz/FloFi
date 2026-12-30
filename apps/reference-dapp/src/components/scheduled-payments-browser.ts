// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-SOLANA-003 (ADR-0014): asks the owner's own wallet for one step of a plan. Another wallet gets every transaction in one request (Phantom and Solflare show them on one screen); FloFi Wallet
 * asks for each one. What comes back is checked by the server against what it asked for, byte for byte.
 */
import type { WorkflowOwner } from '../domain/saved-workflow';
import { connectSolanaWallet, signAllWithSolanaWallet, type SolanaSession } from '../wallet/solana-wallet';
import { walletPreference } from '../wallet/wallet-registry';

const CODE = /^[A-Z][A-Z0-9_]{2,80}$/;
/** What a wallet that did not sign said, as a code. Only for errors of the wallet itself: one of FloFi's server is not the wallet's. */
export const walletFailure = (cause: unknown): string => {
  const { code, message, name } = (cause ?? {}) as { code?: unknown; message?: unknown; name?: unknown };
  if (typeof message === 'string' && CODE.test(message)) return message;
  return code === 4001 || /reject|declin|denied|cancel/i.test(`${String(name ?? '')} ${String(message ?? '')}`) ? 'WALLET_REQUEST_REJECTED' : 'SCHEDULED_PAYMENT_WALLET_FAILED';
};
/** The owner's wallet on mainnet: the connected one, or the wallet they chose, for the owner's own account of it. */
export async function planWallet(owner: WorkflowOwner, shared: SolanaSession | null): Promise<SolanaSession> {
  if (shared?.account.address === owner.address && shared.chain === 'solana:mainnet') return shared;
  const chosen = walletPreference().solana;
  try { if (chosen) return await connectSolanaWallet(chosen, 'solana:mainnet', 'SCHEDULED_PAYMENT', { account: owner.address }); } catch (cause) { if (walletFailure(cause) === 'WALLET_REQUEST_REJECTED') throw new Error('WALLET_REQUEST_REJECTED', { cause }); }
  throw new Error('SOLANA_WALLET_SESSION_REQUIRED');
}
/** FloFi Wallet signs one transaction at a time, each on its own screen. */
export const oneAtATime = (session: SolanaSession): boolean => 'isFloFiWallet' in session.wallet;
export async function signPlanStep(session: SolanaSession, planId: string, transactions: readonly string[], progress: (done: number) => void): Promise<string[]> {
  try {
    if (!oneAtATime(session)) return await signAllWithSolanaWallet(session, transactions, 'SCHEDULED_PAYMENT', undefined, 12);
    const { signScheduledTransaction } = await import('../wallet/flofi-privy-signer'), signed: string[] = [];
    for (const transaction of transactions) { signed.push(await signScheduledTransaction(session.account.address, planId, transaction)); progress(signed.length); }
    return signed;
  } catch (cause) { throw new Error(walletFailure(cause), { cause }); }
}
