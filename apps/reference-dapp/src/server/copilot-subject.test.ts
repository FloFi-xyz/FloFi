// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-SECURITY-HARDENING-001: Copilot attribution asks nobody for anything new. A signed-in account counts against the account; a wallet
 * proven in this browser counts against the one account holding it or itself. Clients without a verified session have no subject.
 */
import { describe, expect, it, vi } from 'vitest';
vi.mock('../accounts/account-host.ts', () => ({ accountHost: async () => null, currentAccountSession: async () => null }));
vi.mock('./session-principal.ts', () => ({ currentWalletPrincipals: async () => [] }));
const { copilotSubject } = await import('./copilot-subject');

const ACCOUNT = 'acct_' + 'b'.repeat(32), EVM = { namespace: 'eip155' as const, address: '0x' + 'ab'.repeat(20) };
const SOL = { namespace: 'solana' as const, address: '7EcDhSYGxXyscszYEp35KHN8vvw3svAuLKTzXwCFLtV' };
const env = { FLOFI_SESSION_SECRET: 's'.repeat(40) };

describe('BUILD-FLOFI-SECURITY-HARDENING-001 Copilot subject', () => {
  it('prefers the signed-in account, never consulting wallets', async () => {
    const wallets = vi.fn(async () => [EVM]);
    expect(await copilotSubject(env, { account: async () => ACCOUNT, wallets, holder: async () => null })).toEqual({ kind: 'ACCOUNT', subject: `account:${ACCOUNT}` });
    expect(wallets).not.toHaveBeenCalled();
  });
  it('maps a proven wallet to the account holding it, else to the wallet itself (EVM first, Solana case kept)', async () => {
    expect(await copilotSubject(env, { account: async () => null, wallets: async () => [SOL, EVM], holder: async w => w.namespace === 'eip155' ? ACCOUNT : null }))
      .toEqual({ kind: 'ACCOUNT', subject: `account:${ACCOUNT}` });
    expect(await copilotSubject(env, { account: async () => null, wallets: async () => [SOL], holder: async () => null }))
      .toEqual({ kind: 'WALLET', subject: `wallet:solana:${SOL.address}` });
    await expect(copilotSubject(env, { account: async () => null, wallets: async () => [EVM], holder: async () => { throw new Error('db down'); } }))
      .rejects.toThrow('db down');
    expect(await copilotSubject(env, { account: async () => null, wallets: async () => [EVM, SOL], holder: async wallet => wallet === SOL ? ACCOUNT : null }))
      .toEqual({ kind: 'ACCOUNT', subject: `account:${ACCOUNT}` });
  });
  it('requires an authenticated account or an existing wallet proof', async () => {
    expect(await copilotSubject(env)).toBeNull();
  });
});
