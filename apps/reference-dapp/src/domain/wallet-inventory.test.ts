// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import type { AccountWallet } from '../accounts/account-model';
import type { SavedWallet } from './credentials';
import type { DelegationOverviewView } from '../delegation/views';
import { automationEvidence, resolveWallet, walletContext, type WalletEvidence } from './wallet-context';
import { UNIVERSAL_NETWORKS, UNIVERSAL_QUOTE_SUBJECTS } from '@defi-workflow-engine/workflow-contracts';
import { accountWalletContext, resolveOperationWallet, walletInventory, walletStatus, type ActiveWallet } from './wallet-inventory';

// Synthetic addresses only.
const EVM = '0x' + '4'.repeat(40), SOL = '7EcDhSYGxXyscszYEp35KHN8vvw3svAuLKTzXwCFLtV', MM = '0x' + '5'.repeat(40);
const account = (ecosystem: 'evm' | 'solana', address: string, origin: AccountWallet['origin'], provider = 'privy', label = `${ecosystem} wallet`): AccountWallet => ({
  id: `${ecosystem}:${address}`, ecosystem, address, origin, provider, providerName: provider === 'privy' ? 'FloFi wallet' : 'MetaMask',
  export: origin === 'external' ? 'none' : 'private-key', label, addedAt: '2026-11-01T00:00:00.000Z' });
const saved = (ecosystem: 'evm' | 'solana', address: string, providerKey: string, label = 'Main'): SavedWallet => ({ id: `${ecosystem}:${providerKey}:${address}`,
  ecosystem, address, providerKey, providerName: providerKey, label, lastNetwork: null, addedAt: '2026-11-01T00:00:00.000Z' });
const active = (ecosystem: 'evm' | 'solana', address: string, providerKey: string): ActiveWallet => ({ ecosystem, address, providerKey, providerName: providerKey, network: null });

describe('operation wallet selection', () => {
  it('selects only a compatible account from the admitted inventory', () => {
    expect(resolveOperationWallet('solana', [EVM, SOL])).toEqual({ kind: 'RESOLVED', address: SOL });
    expect(resolveOperationWallet('evm', [SOL, EVM])).toEqual({ kind: 'RESOLVED', address: EVM });
    expect(resolveOperationWallet('solana', [])).toEqual({ kind: 'MISSING' });
    expect(resolveOperationWallet('solana', [EVM])).toEqual({ kind: 'UNSUPPORTED' });
    expect(resolveOperationWallet('solana', [UNIVERSAL_QUOTE_SUBJECTS.SOLANA])).toEqual({ kind: 'UNSUPPORTED' });
  });

  it('honors an admitted override and refuses ambiguity, another account, or a wrong-chain override', () => {
    expect(resolveOperationWallet('evm', [EVM, MM])).toEqual({ kind: 'AMBIGUOUS' });
    expect(resolveOperationWallet('evm', [EVM, MM], MM)).toEqual({ kind: 'RESOLVED', address: MM });
    expect(resolveOperationWallet('evm', [EVM], MM)).toEqual({ kind: 'UNAUTHORIZED' });
    expect(resolveOperationWallet('evm', [EVM], SOL)).toEqual({ kind: 'UNSUPPORTED' });
  });
});

describe('BUILD-FLOFI-WALLET-UX-EXECUTION-FIX-001 one Wallets section (P1-03, T09)', () => {
  it('lists Privy EVM and Solana wallets and a connected Phantom once each, with their designation and an honest status', () => {
    const list = walletInventory({ account: [account('evm', EVM, 'generated'), account('solana', SOL, 'generated')], saved: [],
      active: [active('solana', '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM', 'Phantom')] });
    expect(list.map(entry => [entry.ecosystem, entry.designation, walletStatus(entry)])).toEqual([
      ['evm', 'privy', 'Not connected'], ['solana', 'privy', 'Not connected'], ['solana', 'external', 'Connected · not saved']]);
  });
  it('never lists the same account twice: a connected account wallet is one Active entry (EVM case-insensitively)', () => {
    const list = walletInventory({ account: [account('evm', EVM, 'generated')], saved: [], active: [active('evm', EVM.toUpperCase().replace('0X', '0x'), 'xyz.flofi.wallet:' + EVM)] });
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ designation: 'privy', label: 'evm wallet', account: { address: EVM } });
    expect(walletStatus(list[0]!)).toBe('Active');
  });
  it('merges an account wallet with its device reference by identity, never by label, and keeps distinct providers distinct', () => {
    const list = walletInventory({ account: [account('evm', MM, 'external', 'io.metamask', 'MetaMask')],
      saved: [saved('evm', MM, 'io.metamask', 'Same label'), saved('evm', '0x' + '9'.repeat(40), 'io.rabby', 'MetaMask')], active: [] });
    expect(list).toHaveLength(2);
    expect(list.find(entry => entry.address === MM)).toMatchObject({ account: { origin: 'external' }, saved: { providerKey: 'io.metamask' }, designation: 'external' });
    expect(list.find(entry => entry.address !== MM)).toMatchObject({ account: null, designation: 'external' });
    expect(walletStatus(list.find(entry => entry.address === MM)!)).toBe('Not connected');
    expect(walletStatus(list.find(entry => entry.address !== MM)!)).toBe('Saved');
  });
  it('attaches an account wallet to the connected entry when the same address is saved under two providers', () => {
    const list = walletInventory({ account: [account('evm', MM, 'external', 'io.metamask')], saved: [saved('evm', MM, 'io.rabby'), saved('evm', MM, 'io.metamask')],
      active: [active('evm', MM, 'io.metamask')] });
    expect(list).toHaveLength(2);
    expect(list.filter(entry => entry.account)).toEqual([expect.objectContaining({ saved: expect.objectContaining({ providerKey: 'io.metamask' }), active: expect.any(Object) })]);
  });
  it('a connected FloFi wallet without an account record yet is still designated as Privy-managed', () => {
    const [entry] = walletInventory({ account: [], saved: [], active: [active('evm', EVM, 'xyz.flofi.wallet:' + EVM)], isFloFiProvider: wallet => wallet.providerKey.startsWith('xyz.flofi.wallet') });
    expect(entry).toMatchObject({ designation: 'privy', label: 'EVM Default' });
  });
  it('an account wallet keeps one stable key and place whether or not it is connected (no remount, no jump)', () => {
    const wallets = [account('evm', EVM, 'generated'), account('solana', SOL, 'generated')];
    const before = walletInventory({ account: wallets, saved: [], active: [] }).map(entry => entry.key);
    const after = walletInventory({ account: wallets, saved: [], active: [active('evm', EVM, 'xyz.flofi.wallet:' + EVM)] }).map(entry => entry.key);
    expect(after).toEqual(before);
  });
});

describe('UFA-001 scoped account inventory', () => {
  const base = UNIVERSAL_NETWORKS.base.chain, solana = UNIVERSAL_NETWORKS.solana.chain;
  const btc = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
  const sign = { chain: base, use: 'SIGN' as const, enabled: true };
  const connection = (address: string, provider = 'browser'): WalletEvidence => ({ namespace: 'eip155', address, provider, origin: 'CONNECTED',
    session: { chain: base, canSign: true } });

  it('projects one account without sharing permissions across providers, ecosystems, sessions or grants', () => {
    const view = { accountId: 'account-a', wallets: [account('evm', EVM, 'generated'), account('solana', SOL, 'external', 'Phantom')] };
    const device = { saved: [saved('evm', EVM, 'rabby'), saved('evm', EVM, 'browser')], active: [active('evm', EVM, 'browser')] };
    const context = accountWalletContext(view, device, [
      { namespace: 'bip122', address: btc, provider: 'FLOFI_EMBEDDED', verified: true, readable: true, origin: 'ACCOUNT' },
      { namespace: 'bip122', address: btc.toUpperCase(), origin: 'PROOF', verified: true },
      { namespace: 'eip155', address: MM, origin: 'GRANT', grant: { grantId: 'g', authorizationId: 'a', chain: base, state: 'ACTIVE', available: true } },
      connection(MM),
    ]);
    expect(context.accountId).toBe(view.accountId);
    expect(context.primary).toHaveLength(2);
    expect(context.wallets).toHaveLength(4);
    expect(context.wallets[0]).toMatchObject({ verified: true, connected: true, signing: [] });
    expect(context.wallets[1]).toMatchObject({ verified: true, connected: false, networks: [solana] });
    expect(context.wallets[2]).toMatchObject({ verified: true, canonical: btc, readable: true, signing: [] });
    expect(context.wallets[3]).toMatchObject({ automation: true, readable: false, receivable: false, signing: [], grants: [{ grantId: 'g' }] });
    expect(resolveWallet(context, sign).kind).toBe('UNAUTHORIZED');
    expect(resolveWallet(context, { ...sign, chain: solana }).kind).toBe('DISCONNECTED');
    expect(resolveWallet(context, { ...sign, chain: solana, use: 'RECEIVE' })).toEqual({ kind: 'RESOLVED', address: SOL });
    expect(resolveWallet(context, { ...sign, chain: UNIVERSAL_NETWORKS.bitcoin.chain, use: 'RECEIVE' }).kind).toBe('UNSUPPORTED');
    expect(accountWalletContext(null, device, [connection(MM)]).wallets).toMatchObject([{ verified: false, signing: [] }]);
  });

  it('uses only current signer capabilities on the selected network and never substitutes another bound address', () => {
    const readOnly: WalletEvidence = { namespace: 'eip155', address: MM, origin: 'ACCOUNT', verified: true, readable: true };
    const one = walletContext([readOnly, connection(EVM), connection(EVM)]);
    expect(resolveWallet(one, sign)).toEqual({ kind: 'RESOLVED', address: EVM });
    expect(resolveWallet(one, { ...sign, enabled: false }).kind).toBe('DISABLED');
    expect(resolveWallet(one, { ...sign, chain: 'eip155:999999' }).kind).toBe('UNSUPPORTED');
    expect(resolveWallet(one, { ...sign, chain: UNIVERSAL_NETWORKS.ethereum.chain }).kind).toBe('UNAUTHORIZED');
    expect(resolveWallet(one, { ...sign, address: MM }).kind).toBe('DISCONNECTED');
    expect(resolveWallet(one, { ...sign, bound: MM, address: EVM }).kind).toBe('UNAUTHORIZED');
    const two = walletContext([connection(EVM), connection(MM)]);
    expect(resolveWallet(two, sign).kind).toBe('AMBIGUOUS');
    expect(resolveWallet(two, { ...sign, bound: MM })).toEqual({ kind: 'RESOLVED', address: MM });
    expect(resolveWallet(walletContext([connection(EVM), connection(EVM, 'second')]), sign).kind).toBe('AMBIGUOUS');
    for (const state of ['LOADING', 'UNAVAILABLE'] as const) expect(resolveWallet(walletContext([connection(EVM)], state), sign).kind).toBe(state);
    expect(resolveWallet(walletContext([]), sign).kind).toBe('MISSING');
  });

  it('keeps production Solana automation off even if a stale overview lists the chain', () => {
    const overview = { availability: { enabled: true, mode: 'PRODUCTION', automationWallet: { unavailable: null, chains: [solana] } },
      authorizations: [{ authorizationId: 'auth', manifest: {}, wallet: { grantId: 'grant', address: SOL, state: 'ACTIVE', chain: solana } }] } as unknown as DelegationOverviewView;
    expect(automationEvidence(overview)[0]?.grant).toMatchObject({ authorizationId: 'auth', available: false });
    expect(walletContext(automationEvidence(overview)).wallets[0]?.signing).toEqual([]);
  });
});
