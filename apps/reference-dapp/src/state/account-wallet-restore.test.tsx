// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P09): on /approve the account's own FloFi wallet comes back only when this person already used it in this browser. The
 * real component runs on the real discovery, account sync and wallet stores; the account read, the ownership sessions, MetaMask and Phantom are doubles. Nothing
 * signs, prompts or leaves the process.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { setActiveNetworkScope } from '../domain/network-scope';
import { deferred, HookHarness } from '../test-utils/hook-harness';

type Session = { readonly account: string } | null;
const f = vi.hoisted(() => ({ account: [] as { ecosystem: 'evm' | 'solana'; address: string }[], evm: vi.fn(), solana: vi.fn(), gate: vi.fn() }));
vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks }));
vi.mock('../app/flofi-wallet-action', () => ({ floFiWalletInfo: async () => ({ ok: true, value: { walletOrigin: null, wallets: f.account } }), floFiWalletHandoff: f.gate, floFiEvmPendingNonce: f.gate,
  floFiEvmFees: f.gate, floFiEvmBroadcast: f.gate, floFiEvmAtomic: f.gate, floFiEvmBatchReceipt: f.gate, floFiSigningGate: f.gate, floFiMessageGate: f.gate }));
vi.mock('../app/wallet-session-action', () => ({ walletSessionStatus: f.evm, solanaSessionStatus: f.solana }));
vi.mock('../components/wallet-selector', () => ({ useWalletSelector: () => ({ open: false, choose: async () => null }) }));
vi.mock('./workflow-store', () => ({ useWorkflow: () => ({ runtimeWorkflow: { workflowId: 'w', revision: 1, nodes: [], edges: [] } }) }));
const off = vi.hoisted(() => (names: readonly string[]) => Object.fromEntries(names.map(name => [name, async () => ({ ok: false, code: 'UNUSED' })])));
vi.mock('../app/jupiter-action', () => off(['jupiterInfo', 'jupiterSimulate', 'jupiterReview', 'jupiterInvalidate', 'jupiterBegin', 'jupiterWalletFailure', 'jupiterSubmit', 'jupiterObserve', 'jupiterStatus']));
vi.mock('../app/solana-devnet-action', () => off(['solanaDevnetInfo', 'solanaDevnetSimulate', 'solanaDevnetReview', 'solanaDevnetInvalidate', 'solanaDevnetBegin', 'solanaDevnetWalletFailure', 'solanaDevnetSubmit',
  'solanaDevnetObserve', 'solanaDevnetStatus']));
vi.mock('./capability-snapshot', () => ({ deploymentCapability: async () => ({ ok: false, code: 'UNUSED' }) }));

const { AccountWalletAutoConnect } = await import('./account-wallet-autoconnect');
const { Build009WalletProvider, useBuild009Wallet } = await import('./build009-wallet-store');
const { JupiterProvider, useJupiter } = await import('./jupiter-store');
const { syncFloFiWallets } = await import('../wallet/flofi-wallet-sync');
const { floFiWalletKey } = await import('../wallet/evm-discovery');
const { registerSolanaWallet } = await import('../wallet/solana-wallet');
const { updateWalletPreference, walletPreference } = await import('../wallet/wallet-registry');
const { rememberSignIn } = await import('../wallet/sign-in-wallet');

const A = '0x' + 'a'.repeat(40), B = '0x' + 'b'.repeat(40), EXTERNAL = '0x' + 'e'.repeat(40);
const SOL_A = '7'.repeat(32) + 'abcd', SOL_B = '8'.repeat(32) + 'dcba', SOL_EXTERNAL = '9'.repeat(36);
const evm = (address: string) => ({ ecosystem: 'evm' as const, address }), solana = (address: string) => ({ ecosystem: 'solana' as const, address });
/** MetaMask as this page finds it: `authorized` answers silent reads; a request for accounts would be a prompt. */
const metaMask = (authorized: boolean) => ({ calls: [] as string[], async request({ method }: { method: string }) {
  this.calls.push(method);
  return method === 'eth_chainId' ? '0x2105' : method === 'eth_accounts' ? authorized ? [EXTERNAL] : [] : (() => { throw new Error('PROMPT'); })();
}, on() {}, removeListener() {} });

let host: HookHarness, wallet: ReturnType<typeof useBuild009Wallet>, session: ReturnType<typeof useJupiter>, rerender: () => void;
function browser(extension?: ReturnType<typeof metaMask>) {
  const store = new Map<string, string>();
  const target = Object.assign(new EventTarget(), { setTimeout, clearTimeout, localStorage: { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => { store.set(key, value); } } });
  Object.assign(target, { top: target, self: target });
  if (extension) target.addEventListener('eip6963:requestProvider', () => target.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail: { provider: extension, info: { rdns: 'io.metamask', uuid: 'm', name: 'MetaMask' } } })));
  vi.stubGlobal('window', target);
}
function Probe() { wallet = useBuild009Wallet(); session = useJupiter(); return null; }
const settle = async (rounds = 6) => { for (let i = 0; i < rounds; i++) { await new Promise(resolve => setTimeout(resolve, 0)); rerender(); } };
/** One page load: /approve unless said otherwise. The account's wallets register after the page mounts, as WalletSelectorProvider does. */
async function open(props: { disabled?: boolean; restoreOnly?: boolean } = { restoreOnly: true }) {
  host = new HookHarness();
  rerender = () => { host.render(() => renderToStaticMarkup(<Build009WalletProvider><JupiterProvider><AccountWalletAutoConnect {...props}/><Probe/></JupiterProvider></Build009WalletProvider>)); };
  rerender();
  await syncFloFiWallets({ force: true });
  await settle();
}

beforeEach(() => {
  setActiveNetworkScope('PUBLIC_MAINNET');
  f.account = [evm(A)]; f.evm.mockResolvedValue(null); f.solana.mockResolvedValue(null);
  browser();
});
afterEach(async () => {
  // The registries live as long as the module: every entry this page listed is retired before the next one opens.
  f.account = []; await syncFloFiWallets({ force: true });
  host.unmount(); expect(f.gate).not.toHaveBeenCalled();
  vi.clearAllMocks(); vi.unstubAllGlobals(); setActiveNetworkScope(null);
});

describe('/approve restores the FloFi wallet this person already used, and never chooses one', () => {
  it('brings back the wallet last picked in this browser, among several, and leaves that choice as it was', async () => {
    f.account = [evm(A), evm(B), solana(SOL_A), solana(SOL_B)];
    updateWalletPreference({ evm: floFiWalletKey(B), solana: 'FloFi Wallet 888888…dcba' });
    const before = walletPreference();
    await open();
    expect(wallet.account).toBe(B); expect(session.session?.account.address).toBe(SOL_B);
    expect(walletPreference()).toEqual(before);
  });
  it('brings back the wallet this browser proved, among several, without recording it as the person\'s choice', async () => {
    f.account = [evm(A), evm(B), solana(SOL_A), solana(SOL_B)];
    f.evm.mockResolvedValue({ account: B } satisfies Session); f.solana.mockResolvedValue({ account: SOL_A } satisfies Session);
    await open();
    expect(wallet.account).toBe(B); expect(session.session?.account.address).toBe(SOL_A);
    expect(walletPreference()).toEqual({ evm: null, solana: null, evmDisconnected: false, solanaDisconnected: false });
    expect(f.evm).toHaveBeenCalledOnce(); expect(f.solana).toHaveBeenCalledOnce();
  });
  it('never takes "the only one": with nothing picked and nothing proved it stays disconnected, where /app connects it', async () => {
    f.account = [evm(A), solana(SOL_A)];
    await open();
    expect(wallet.account).toBeNull(); expect(session.session).toBeNull();
    host.unmount();
    await open({});
    expect(wallet.account).toBe(A); expect(session.session?.account.address).toBe(SOL_A);
    // /app never asks what was proved: its rule and its requests are the ones it always had.
    expect(f.evm).toHaveBeenCalledOnce();
  });
  it('ignores a proved wallet this signed-in account does not hold', async () => {
    f.evm.mockResolvedValue({ account: EXTERNAL } satisfies Session); f.solana.mockResolvedValue({ account: SOL_EXTERNAL } satisfies Session);
    f.account = [evm(A), solana(SOL_A)];
    await open();
    expect(wallet.account).toBeNull(); expect(session.session).toBeNull();
  });
  it('never stands in for an external wallet: the one last picked, or one that answers silently', async () => {
    f.account = [evm(A), solana(SOL_A)]; f.evm.mockResolvedValue({ account: A } satisfies Session); f.solana.mockResolvedValue({ account: SOL_A } satisfies Session);
    updateWalletPreference({ evm: 'io.metamask', solana: 'Phantom' });
    await open();
    expect(wallet.account).toBeNull(); expect(session.session).toBeNull();
    host.unmount();
    // Nothing picked, MetaMask authorized: it is read silently (never prompted) and stays.
    const extension = metaMask(true); browser(extension);
    f.account = []; await syncFloFiWallets({ force: true }); f.account = [evm(A)];
    await open();
    expect(wallet.account).toBe(EXTERNAL); expect(extension.calls).not.toContain('eth_requestAccounts');
  });
  it('restores beside an installed MetaMask that never authorized FloFi, without prompting it', async () => {
    const extension = metaMask(false); browser(extension); f.evm.mockResolvedValue({ account: A } satisfies Session);
    await open();
    expect(wallet.account).toBe(A); expect(extension.calls).not.toContain('eth_requestAccounts');
  });
  it('stays off after an explicit Disconnect until the person signs in again', async () => {
    f.account = [evm(A), solana(SOL_A)]; f.evm.mockResolvedValue({ account: A } satisfies Session); f.solana.mockResolvedValue({ account: SOL_A } satisfies Session);
    updateWalletPreference({ evmDisconnected: true, solanaDisconnected: true });
    await open();
    expect(wallet.account).toBeNull(); expect(session.session).toBeNull();
    host.unmount(); rememberSignIn('email');
    await open();
    expect(wallet.account).toBe(A); expect(session.session?.account.address).toBe(SOL_A);
    expect(walletPreference()).toMatchObject({ evmDisconnected: true, solanaDisconnected: true });
  });
  it('a failed session read restores nothing more and blocks nothing; a read that never answers does not hold the picked wallet', async () => {
    f.evm.mockRejectedValue(new Error('offline')); f.solana.mockRejectedValue(new Error('offline'));
    await open();
    expect(wallet.account).toBeNull(); expect(wallet.busy).toBe(false);
    host.unmount();
    f.evm.mockReturnValue(deferred<Session>().promise); updateWalletPreference({ evm: floFiWalletKey(A) });
    await open();
    expect(wallet.account).toBe(A);
  });
  it('a late answer never replaces what the person did meanwhile, and a wallet that left is not brought back again', async () => {
    const late = deferred<Session>(); f.account = [evm(A), evm(B)]; f.evm.mockReturnValue(late.promise);
    await open();
    await wallet.connectWith(`evm:flofi:${A}`); await settle();
    late.resolve({ account: B }); await settle();
    expect(wallet.account).toBe(A); expect(walletPreference().evm).toBe(floFiWalletKey(A));
    // Once per page: retired (its session ended) and listed again, it waits for a choice.
    f.account = []; await syncFloFiWallets({ force: true }); await settle();
    expect(wallet.account).toBeNull();
    f.account = [evm(A)]; await syncFloFiWallets({ force: true }); await settle();
    expect(wallet.account).toBeNull();
  });
  it('reads and restores nothing where it is off: /mcp/approve and engineering certification', async () => {
    updateWalletPreference({ evm: floFiWalletKey(A) }); f.evm.mockResolvedValue({ account: A } satisfies Session);
    await open({ disabled: true, restoreOnly: true });
    expect(wallet.account).toBeNull();
    host.unmount(); setActiveNetworkScope('ENGINEERING');
    await open();
    expect(wallet.account).toBeNull(); expect(f.evm).not.toHaveBeenCalled(); expect(f.solana).not.toHaveBeenCalled();
  });
  it('finds no FloFi wallet to restore inside another site\'s frame', async () => {
    Object.assign(window, { top: {} }); f.evm.mockResolvedValue({ account: A } satisfies Session);
    await open();
    expect(wallet.account).toBeNull();
  });
  it('leaves an external Solana wallet to its own store', async () => {
    const chains = ['solana:mainnet'], account = { address: SOL_EXTERNAL, chains, features: ['solana:signTransaction'] }, prompts: unknown[] = [];
    const unregister = registerSolanaWallet({ name: 'Phantom', chains, accounts: [account], features: { 'solana:signTransaction': {},
      'standard:connect': { connect: async (input?: { silent?: boolean }) => { if (!input?.silent) prompts.push(input); return { accounts: [account] }; } } } });
    try {
      f.account = [solana(SOL_A)]; f.solana.mockResolvedValue({ account: SOL_A } satisfies Session); updateWalletPreference({ solana: 'Phantom' });
      await open();
      expect(session.session?.account.address).toBe(SOL_EXTERNAL); expect(prompts).toEqual([]);
    } finally { unregister(); }
  });
});
