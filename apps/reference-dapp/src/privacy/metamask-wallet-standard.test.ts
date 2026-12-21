// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-CLOAK-ACCESS-CHAT-001 (P01): MetaMask's Solana Wallet Standard provider, as its published source behaves
 * (`@metamask/solana-wallet-standard` 1.0.0, `dist/wallet.mjs`): `accounts` and `features` are getters that build new objects on every read;
 * the wallet lists exactly ONE account, the one its own multichain session selects; `solana:signTransaction` declares ['legacy', 0]; and it
 * re-selects that account from its `wallet_sessionChanged` notifications, emitting `change` with a NEW account object whenever the selected
 * address differs. This is a test double of that shape only: it proves FloFi's checks against those semantics, not that a given installed
 * extension behaves this way (that stays the owner's live acceptance).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Account = { readonly address: string; readonly publicKey: Uint8Array; readonly chains: readonly string[]; readonly features: readonly string[] };
const CHAINS = ['solana:mainnet', 'solana:devnet', 'solana:testnet'];
const FEATURES = ['solana:signAndSendTransaction', 'solana:signTransaction', 'solana:signMessage', 'solana:signIn'];
const A = 'MetaMaskSolanaAccountA1111111111111111111111', B = 'MetaMaskSolanaAccountB2222222222222222222222';

class MetaMaskShapedWallet {
  readonly version = '1.0.0'; readonly name = 'MetaMask'; readonly icon = 'data:image/svg+xml;base64,PHN2Zy8+'; readonly chains = CHAINS;
  #account: Account | undefined; #listeners: ((event: { accounts: readonly Account[] }) => void)[] = [];
  constructor(private readonly options: { signMessage?: boolean; versions?: readonly unknown[] } = {}) {}
  #make(address: string): Account { return Object.freeze({ address, publicKey: new Uint8Array(32), chains: CHAINS, features: FEATURES }); }
  get accounts() { return this.#account ? [this.#account] : []; }
  get features() {
    const all: Record<string, unknown> = {
      'standard:connect': { version: '1.0.0', connect: async () => { if (!this.#account) this.select(A); return { accounts: this.accounts }; } },
      'standard:disconnect': { version: '1.0.0', disconnect: async () => { this.#account = undefined; this.#emit(); } },
      'standard:events': { version: '1.0.0', on: (_event: 'change', listener: (event: { accounts: readonly Account[] }) => void) => {
        this.#listeners.push(listener); return () => { this.#listeners = this.#listeners.filter(item => item !== listener); }; } },
      'solana:signAndSendTransaction': { version: '1.0.0', supportedTransactionVersions: ['legacy', 0], signAndSendTransaction: vi.fn() },
      'solana:signTransaction': { version: '1.0.0', supportedTransactionVersions: this.options.versions ?? ['legacy', 0],
        signTransaction: async (...inputs: { transaction: Uint8Array }[]) => inputs.map(input => ({ signedTransaction: input.transaction })) },
    };
    if (this.options.signMessage !== false) all['solana:signMessage'] = { version: '1.0.0',
      signMessage: async (...inputs: { message: Uint8Array }[]) => inputs.map(input => ({ signedMessage: input.message, signature: new Uint8Array(64) })) };
    return all;
  }
  /** MetaMask's `updateSession`: a new account object every time; `change` only when the selected address differs. */
  select(address: string) {
    const previous = this.#account?.address;
    this.#account = this.#make(address);
    if (address !== previous) this.#emit();
  }
  #emit() { for (const listener of this.#listeners) listener({ accounts: this.accounts }); }
}

beforeEach(() => { vi.resetModules(); vi.stubGlobal('window', new EventTarget()); });
afterEach(() => {
  vi.doUnmock('../server/conversation-scope');
  vi.doUnmock('../server/history-principals');
  vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.resetModules();
});
async function connected(options?: ConstructorParameters<typeof MetaMaskShapedWallet>[0]) {
  const wallet = await import('../wallet/solana-wallet'), vault = await import('./vault');
  const provider = new MetaMaskShapedWallet(options);
  const unregister = wallet.registerSolanaWallet(provider as unknown as Parameters<typeof wallet.registerSolanaWallet>[0]);
  const session = await wallet.connectSolanaWallet('MetaMask');
  return { wallet, vault, provider, session, unregister };
}

describe('MetaMask on Solana: Cloak eligibility through the existing Wallet Standard checks', () => {
  it('a freshly connected MetaMask-shaped wallet passes the full capability check (messages, legacy and v0 transactions)', async () => {
    const { vault, session } = await connected();
    expect(vault.privacyWalletMode(session)).toBe('full');
    expect(vault.privacyWalletIssue(session)).toBeNull();
  });
  it('root cause: after MetaMask re-selects another account, the successor session it reports stays eligible', async () => {
    const { wallet, vault, provider, session } = await connected();
    let successor: Awaited<typeof session> | null = null;
    wallet.subscribeSolanaSession(session, next => { successor = next; });
    provider.select(B);
    expect(successor).not.toBeNull();
    const next = successor!;
    expect(next.account.address).toBe(B);
    expect(next.wallet).toBe(session.wallet);
    // Before this build the successor was never issued: public signing worked, while every private surface (`privacyWalletMode` → null) hid.
    expect(wallet.isSolanaSessionActive(next)).toBe(true);
    expect(vault.privacyWalletMode(next)).toBe('full');
    // The previous session is retired: it can neither sign nor hold a private account.
    expect(wallet.isSolanaSessionActive(session)).toBe(false);
    expect(vault.privacyWalletIssue(session)).toBe('INACTIVE');
    await expect(wallet.signWithSolanaWallet(session, btoa('\x01'), 'CLOAK')).rejects.toThrow('CLOAK_WALLET_CHANGED');
  });
  it('A → B → A: the intermediate successor is retired with the session it replaced', async () => {
    const { wallet, vault, provider, session } = await connected();
    const seen: NonNullable<Awaited<typeof session>>[] = [];
    wallet.subscribeSolanaSession(session, next => { if (next) seen.push(next); });
    provider.select(B); provider.select(A);
    expect(seen.map(item => item.account.address)).toEqual([B, A]);
    expect(wallet.isSolanaSessionActive(seen[0]!)).toBe(false);
    await expect(wallet.signWithSolanaWallet(seen[0]!, btoa('\x01'), 'CLOAK')).rejects.toThrow('CLOAK_WALLET_CHANGED');
    expect(vault.privacyWalletMode(seen[1]!)).toBe('full');
  });
  it('checks the exact newly selected MetaMask account at deposit time, independently of adapter eligibility', async () => {
    const scope = 's'.repeat(32), linked = 'So11111111111111111111111111111111111111112';
    const other = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB';
    vi.stubEnv('VERCEL_ENV', 'preview');
    vi.stubEnv('VERCEL_GIT_COMMIT_REF', 'staging');
    vi.stubEnv('VERCEL_GIT_COMMIT_SHA', 'a'.repeat(40));
    vi.stubEnv('FLOFI_CLOAK_REVISION', 'a'.repeat(40));
    vi.doMock('../server/conversation-scope', () => ({ currentConversationScope: async () => scope }));
    const ownership = vi.fn().mockResolvedValue([{ namespace: 'solana', address: linked }]);
    vi.doMock('../server/history-principals', () => ({ accountWalletPrincipals: ownership }));
    const { cloakExecutionGate } = await import('../app/cloak-execution-action');
    const { wallet, vault, provider, session } = await connected();
    const seen: typeof session[] = [];
    wallet.subscribeSolanaSession(session, next => { if (next) seen.push(next); });
    provider.select(linked);
    expect(await cloakExecutionGate(scope, seen[0]!.account.address)).toEqual({ ok: true });
    provider.select(other);
    expect(vault.privacyWalletMode(seen[0]!)).toBeNull();
    expect(vault.privacyWalletMode(seen[1]!)).toBe('full');
    expect(await cloakExecutionGate(scope, seen[1]!.account.address)).toEqual({ ok: false, code: 'CLOAK_WALLET_NOT_LINKED' });
    provider.select(linked);
    ownership.mockRejectedValueOnce(Error('read failed'));
    expect(await cloakExecutionGate(scope, seen[2]!.account.address)).toEqual({ ok: false, code: 'CLOAK_UNAVAILABLE' });
    expect(await cloakExecutionGate(scope, seen[2]!.account.address)).toEqual({ ok: true });
  });
  it('a re-selection of the same address (a new account object, no change event) keeps the session as it was', async () => {
    const { wallet, vault, provider, session } = await connected();
    const changed = vi.fn();
    wallet.subscribeSolanaSession(session, changed);
    provider.select(A);
    expect(changed).not.toHaveBeenCalled();
    expect(vault.privacyWalletMode(session)).toBe('full');
  });
  it('a successor is issued only for an account the same provider still lists, and never survives the provider', async () => {
    const { wallet, vault, provider, session, unregister } = await connected();
    let successor: Awaited<typeof session> | null = null;
    wallet.subscribeSolanaSession(session, next => { if (next) successor = next; });
    provider.select(B);
    expect(wallet.isSolanaSessionActive(successor!)).toBe(true);
    unregister();
    expect(vault.privacyWalletMode(successor!)).toBeNull();
    expect(wallet.isSolanaSessionActive(successor!)).toBe(false);
  });
  it('disconnecting in the wallet ends eligibility; reconnecting through the verified path restores it', async () => {
    const { wallet, vault, provider, session } = await connected();
    let current: Awaited<typeof session> | null = session;
    wallet.subscribeSolanaSession(session, next => { current = next; });
    await (provider.features['standard:disconnect'] as { disconnect(): Promise<void> }).disconnect();
    expect(current).toBeNull();
    expect(vault.privacyWalletMode(session)).toBeNull();
    expect(vault.privacyWalletMode(await wallet.connectSolanaWallet('MetaMask'))).toBe('full');
  });
  it('capabilities, not the display name, decide: a "MetaMask" without message signing or v0 is not eligible', async () => {
    for (const options of [{ signMessage: false }, { versions: ['legacy'] }]) {
      vi.resetModules(); vi.stubGlobal('window', new EventTarget());
      const { vault, session } = await connected(options);
      expect(vault.privacyWalletMode(session)).toBeNull();
      expect(vault.privacyWalletIssue(session)).toBe('CAPABILITY');
    }
  });
  it('a session on another cluster is named as the network, never as an incompatible wallet', async () => {
    const { vault, session } = await connected();
    expect(vault.privacyWalletIssue({ ...session, chain: 'solana:devnet' })).toBe('NETWORK');
  });
});
