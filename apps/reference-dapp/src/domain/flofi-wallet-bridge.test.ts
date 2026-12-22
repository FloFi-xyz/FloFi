// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { FLOFI_WALLET_BRIDGE_ISSUE, floFiWalletBridgeIssue } from './flofi-wallet-bridge';
import { translate } from '../i18n/translate';
import { routerNetworksOf } from './router-authoring';
import { SIGNING_FLOWS } from '../wallet/flofi-signing';

const base = { kind: 'router', signerIsFloFiWallet: true, groupedRun: false, executing: false, ecosystem: 'evm' } as const;

describe('FloFi Wallet and bridges (BUILD-FLOFI-BETA-CRITICAL-RECOVERY-001, incident 9)', () => {
  it('P05: a Router or universal bridge from an EVM network is signed by FloFi Wallet; a Solana step on the EVM-only Router is named before Simulate', () => {
    expect(floFiWalletBridgeIssue(base)).toBeNull();
    expect(floFiWalletBridgeIssue({ ...base, kind: 'universal' })).toBeNull();
    // BUILD-FLOFI-MULTICHAIN-COVERAGE-001 (P03): a Solana-source universal bridge (Relay or Mayan) is a flow FloFi Wallet binds.
    expect(floFiWalletBridgeIssue({ ...base, kind: 'universal', ecosystem: 'solana' })).toBeNull();
    expect(floFiWalletBridgeIssue({ ...base, kind: 'router', ecosystem: 'solana' })).toBe(FLOFI_WALLET_BRIDGE_ISSUE.solana);
  });
  it('names a later bridge FloFi Wallet cannot sign before the first step of a step-by-step workflow (wallet-execution review)', () => {
    const later = [{ kind: 'public', chainId: 'eip155:8453' }, { kind: 'router', chainId: 'eip155:8453' }];
    const laterSolana = [{ kind: 'router', chainId: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp' }];
    // P05: a later bridge from an EVM network is signed by the same FloFi Wallet.
    expect(floFiWalletBridgeIssue({ ...base, kind: 'public', laterSteps: later })).toBeNull();
    // A later Solana-source universal bridge is signable by FloFi Wallet (P03); a later Solana Router step would not be.
    expect(floFiWalletBridgeIssue({ ...base, kind: 'solana-swap', ecosystem: 'solana', laterSteps: [{ kind: 'universal', chainId: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp' }] }))
      .toBeNull();
    expect(floFiWalletBridgeIssue({ ...base, kind: 'solana-swap', ecosystem: 'solana', laterSteps: [{ kind: 'router', chainId: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp' }] }))
      .toBe(FLOFI_WALLET_BRIDGE_ISSUE.laterSolana);
    // A bridge signed from the other ecosystem is not signed by this FloFi Wallet; unknown kinds and grouped runs stay silent.
    expect(floFiWalletBridgeIssue({ ...base, kind: 'public', laterSteps: [{ kind: 'universal', chainId: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp' }] })).toBeNull();
    expect(floFiWalletBridgeIssue({ ...base, kind: 'public', laterSteps: [{ kind: null, chainId: 'eip155:8453' }] })).toBeNull();
    expect(floFiWalletBridgeIssue({ ...base, kind: 'solana-swap', ecosystem: 'solana', groupedRun: true, laterSteps: laterSolana })).toBeNull();
  });
  it('mirrors the server: FloFi Wallet binds the universal router from both ecosystems and the certified Router on every mainnet route, never a testnet one', () => {
    const flows = Object.keys(SIGNING_FLOWS).filter(flow => /router|bridge|universal|across|relay/i.test(flow));
    expect(flows.sort()).toEqual(['universal-evm-bridge', 'universal-solana-bridge',
      ...routerNetworksOf('mainnet').map(network => network === 'mainnet' ? 'crosschain-router' : `crosschain-router-${network}`)].sort());
    expect(flows.filter(flow => SIGNING_FLOWS[flow as keyof typeof SIGNING_FLOWS].ecosystem === 'solana')).toEqual(['universal-solana-bridge']);
  });
  it('BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P02): Jupiter Perps is signed by FloFi Wallet, so no other wallet is asked for', () => {
    expect(floFiWalletBridgeIssue({ ...base, kind: 'solana-perps', ecosystem: 'solana' })).toBeNull();
    expect(SIGNING_FLOWS['jupiter-perps'].ecosystem).toBe('solana');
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
  it('P05: a current or later Kamino Lend / Jupiter Lend step is signed by FloFi Wallet', () => {
    const lending = { kind: 'solana-lending', signerIsFloFiWallet: true, groupedRun: false, executing: false, ecosystem: 'solana' as const };
    expect(floFiWalletBridgeIssue(lending)).toBeNull();
    // Swap (Jupiter) → Supply (Kamino Lend): both signed by the same FloFi Wallet.
    expect(floFiWalletBridgeIssue({ ...lending, kind: 'solana-swap', laterSteps: [{ kind: 'solana-lending', chainId: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp' }] }))
      .toBeNull();
    expect(floFiWalletBridgeIssue({ ...lending, kind: 'solana-swap' })).toBeNull();
    // Another wallet, a grouped run or a step already executing: never.
    expect(floFiWalletBridgeIssue({ ...lending, signerIsFloFiWallet: false })).toBeNull();
    expect(floFiWalletBridgeIssue({ ...lending, executing: true })).toBeNull();
    expect(floFiWalletBridgeIssue({ ...lending, groupedRun: true })).toBeNull();
  });
});
