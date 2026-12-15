// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { FLOFI_WALLET_BRIDGE_ISSUE, floFiWalletBridgeIssue } from './flofi-wallet-bridge';
import { translate } from '../i18n/translate';
import { SIGNING_FLOWS } from '../wallet/flofi-signing';

const base = { kind: 'router', signerIsFloFiWallet: true, groupedRun: false, executing: false, ecosystem: 'evm' } as const;

describe('FloFi Wallet and bridges (BUILD-FLOFI-BETA-CRITICAL-RECOVERY-001, incident 9)', () => {
  it('names the limitation before Simulate for a Router or universal bridge FloFi Wallet would sign', () => {
    expect(floFiWalletBridgeIssue(base)).toBe(FLOFI_WALLET_BRIDGE_ISSUE.evm);
    expect(floFiWalletBridgeIssue({ ...base, kind: 'universal' })).toBe(FLOFI_WALLET_BRIDGE_ISSUE.evm);
    // BUILD-FLOFI-MULTICHAIN-COVERAGE-001 (P03): a Solana-source universal bridge (Relay or Mayan) is a flow FloFi Wallet binds.
    expect(floFiWalletBridgeIssue({ ...base, kind: 'universal', ecosystem: 'solana' })).toBeNull();
    expect(floFiWalletBridgeIssue({ ...base, kind: 'router', ecosystem: 'solana' })).toBe(FLOFI_WALLET_BRIDGE_ISSUE.solana);
  });
  it('names a later bridge of a step-by-step workflow before its first step (wallet-execution review)', () => {
    const later = [{ kind: 'public', chainId: 'eip155:8453' }, { kind: 'router', chainId: 'eip155:8453' }];
    expect(floFiWalletBridgeIssue({ ...base, kind: 'public', laterSteps: later })).toBe(FLOFI_WALLET_BRIDGE_ISSUE.laterEvm);
    // A later Solana-source universal bridge is signable by FloFi Wallet (P03); a later Solana Router step would not be.
    expect(floFiWalletBridgeIssue({ ...base, kind: 'solana-swap', ecosystem: 'solana', laterSteps: [{ kind: 'universal', chainId: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp' }] }))
      .toBeNull();
    expect(floFiWalletBridgeIssue({ ...base, kind: 'solana-swap', ecosystem: 'solana', laterSteps: [{ kind: 'router', chainId: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp' }] }))
      .toBe(FLOFI_WALLET_BRIDGE_ISSUE.laterSolana);
    // A bridge signed from the other ecosystem is not signed by this FloFi Wallet; unknown kinds and grouped runs stay silent.
    expect(floFiWalletBridgeIssue({ ...base, kind: 'public', laterSteps: [{ kind: 'universal', chainId: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp' }] })).toBeNull();
    expect(floFiWalletBridgeIssue({ ...base, kind: 'public', laterSteps: [{ kind: null, chainId: 'eip155:8453' }] })).toBeNull();
    expect(floFiWalletBridgeIssue({ ...base, kind: 'public', groupedRun: true, laterSteps: later })).toBeNull();
  });
  it('mirrors the server: the universal Solana-source bridge is the only bridge flow FloFi Wallet can bind', () => {
    expect(Object.keys(SIGNING_FLOWS).filter(flow => /router|bridge|universal|across|relay/i.test(flow))).toEqual(['universal-solana-bridge']);
    expect(SIGNING_FLOWS['universal-solana-bridge'].ecosystem).toBe('solana');
  });
  it.each([
    ['another wallet signs', { signerIsFloFiWallet: false }],
    ['a grouped workflow run (Circle-paid groups are signed by FloFi Wallet)', { groupedRun: true }],
    ['the bridge is already executing', { executing: true }],
    ['a swap FloFi Wallet signs', { kind: 'public' }],
    ['a Jupiter swap', { kind: 'solana-swap' }],
    ['a transfer', { kind: 'transfer' }],
  ] as const)('stays silent when %s', (_name, patch) => {
    expect(floFiWalletBridgeIssue({ ...base, ...patch })).toBeNull();
  });
  it('is said in Portuguese', () => {
    for (const message of Object.values(FLOFI_WALLET_BRIDGE_ISSUE)) {
      const pt = translate('PT', message);
      expect(pt).not.toBe(message);
      expect(pt).toContain('FloFi Wallet');
    }
  });
  it('BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: names a current or later Kamino Lend / Jupiter Lend step before step 1 when FloFi Wallet would sign', () => {
    const lending = { kind: 'solana-lending', signerIsFloFiWallet: true, groupedRun: false, executing: false, ecosystem: 'solana' as const };
    expect(floFiWalletBridgeIssue(lending)).toBe(FLOFI_WALLET_BRIDGE_ISSUE.lending);
    // Swap (Jupiter, signable by FloFi Wallet) → Supply (Kamino Lend): named on the swap, before anything is signed.
    expect(floFiWalletBridgeIssue({ ...lending, kind: 'solana-swap', laterSteps: [{ kind: 'solana-lending', chainId: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp' }] }))
      .toBe(FLOFI_WALLET_BRIDGE_ISSUE.laterLending);
    expect(floFiWalletBridgeIssue({ ...lending, kind: 'solana-swap' })).toBeNull();
    // Another wallet, a grouped run or a step already executing: never.
    expect(floFiWalletBridgeIssue({ ...lending, signerIsFloFiWallet: false })).toBeNull();
    expect(floFiWalletBridgeIssue({ ...lending, executing: true })).toBeNull();
    expect(floFiWalletBridgeIssue({ ...lending, groupedRun: true })).toBeNull();
  });
});
