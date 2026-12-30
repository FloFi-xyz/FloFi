// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-AUTOMATION-SOLANA-003 (ADR-0014): which wallet is asked, how, and what is said when it does not sign. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SolanaSession } from '../wallet/solana-wallet';

const connect = vi.fn(), signAll = vi.fn(), signOne = vi.fn(), preference: { solana: string | null } = { solana: 'Phantom' };
vi.mock('../wallet/solana-wallet', () => ({ connectSolanaWallet: (...args: unknown[]) => connect(...args), signAllWithSolanaWallet: (...args: unknown[]) => signAll(...args) }));
vi.mock('../wallet/wallet-registry', () => ({ walletPreference: () => preference }));
vi.mock('../wallet/flofi-privy-signer', () => ({ signScheduledTransaction: (...args: unknown[]) => signOne(...args) }));
const { oneAtATime, planWallet, signPlanStep, walletFailure } = await import('./scheduled-payments-browser');
const owner = { namespace: 'solana' as const, address: 'OWNER' }, session = (over: object = {}, wallet: object = {}) => ({ account: { address: 'OWNER' }, chain: 'solana:mainnet', wallet: { name: 'Phantom', ...wallet }, ...over }) as unknown as SolanaSession;
beforeEach(() => { connect.mockReset(); signAll.mockReset(); signOne.mockReset(); preference.solana = 'Phantom'; });

describe('the wallet that is asked', () => {
  it('is the connected one only for this owner on mainnet, and otherwise the chosen one for the owner’s own account', async () => {
    const shared = session(); expect(await planWallet(owner, shared)).toBe(shared); expect(connect).not.toHaveBeenCalled();
    const own = session(); connect.mockResolvedValue(own);
    for (const other of [null, session({ chain: 'solana:devnet' }), session({ account: { address: 'OTHER' } })]) expect(await planWallet(owner, other)).toBe(own);
    expect(connect).toHaveBeenCalledWith('Phantom', 'solana:mainnet', 'SCHEDULED_PAYMENT', { account: 'OWNER' });
    connect.mockRejectedValue(new Error('SCHEDULED_PAYMENT_WALLET_CHANGED')); await expect(planWallet(owner, null)).rejects.toThrow('SOLANA_WALLET_SESSION_REQUIRED');
    connect.mockRejectedValue(Object.assign(new Error('User rejected'), { code: 4001 })); await expect(planWallet(owner, null)).rejects.toThrow('WALLET_REQUEST_REJECTED');
    preference.solana = null; await expect(planWallet(owner, null)).rejects.toThrow('SOLANA_WALLET_SESSION_REQUIRED');
  });
  it('gets every transaction in one request, and FloFi Wallet one by one', async () => {
    signAll.mockResolvedValue(['a', 'b']); expect(await signPlanStep(session(), 'plan', ['1', '2'], () => undefined)).toEqual(['a', 'b']); expect(signAll).toHaveBeenCalledTimes(1); expect(signAll.mock.calls[0]!.slice(1, 3)).toEqual([['1', '2'], 'SCHEDULED_PAYMENT']);
    const flofi = session({}, { isFloFiWallet: true }), done: number[] = []; expect([oneAtATime(session()), oneAtATime(flofi)]).toEqual([false, true]);
    signOne.mockImplementation(async (_address, _plan, wire: string) => `s${wire}`); expect(await signPlanStep(flofi, 'plan', ['1', '2'], n => done.push(n))).toEqual(['s1', 's2']); expect(signOne.mock.calls).toEqual([['OWNER', 'plan', '1'], ['OWNER', 'plan', '2']]); expect(done).toEqual([1, 2]); expect(signAll).toHaveBeenCalledTimes(1);
    // Refused half way: nothing is handed over.
    signOne.mockReset(); signOne.mockResolvedValueOnce('s1').mockRejectedValueOnce(new Error('FLOFI_WALLET_REJECTED')); await expect(signPlanStep(flofi, 'plan', ['1', '2'], () => undefined)).rejects.toThrow('FLOFI_WALLET_REJECTED');
  });
  it('says a refusal apart from a wallet that did not answer', () => {
    for (const refused of [Object.assign(new Error('x'), { code: 4001 }), new Error('User declined the request'), new Error('Transaction cancelled'), Object.assign(new Error(''), { name: 'WalletRejectedError' })]) expect(walletFailure(refused)).toBe('WALLET_REQUEST_REJECTED');
    expect(walletFailure(new Error('socket closed'))).toBe('SCHEDULED_PAYMENT_WALLET_FAILED'); expect(walletFailure(new Error('SCHEDULED_PAYMENT_WALLET_CHANGED'))).toBe('SCHEDULED_PAYMENT_WALLET_CHANGED'); expect(walletFailure(null)).toBe('SCHEDULED_PAYMENT_WALLET_FAILED');
  });
});
