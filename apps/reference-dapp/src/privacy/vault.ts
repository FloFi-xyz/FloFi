// SPDX-License-Identifier: AGPL-3.0-only
import type { ExecutionJournal, StrategyManifest } from '@defi-workflow-engine/workflow-contracts';
import type { SolanaTokenSymbol } from '@defi-workflow-engine/action-registry';
import type { recoverNotesFromIndex } from '@cloak.dev/sdk';
import { base64ToBytes, bytesToBase64, isSolanaSessionActive, SOLANA_WALLET_CHAIN, subscribeSolanaSession, type SolanaSession } from '../wallet/solana-wallet';
import { privacyMint, privacyProviders } from './provider';

type Discovery = Pick<Awaited<ReturnType<typeof recoverNotesFromIndex>>, 'notes'>;
type Unlock = { encryption: CryptoKey; lookup: CryptoKey; ownerPublicKey: bigint };
type Scope = { tenant: string; accountId: string; owner: StrategyManifest['owner']; session: SolanaSession; expired: AbortSignal };
type Operation = Pick<ExecutionJournal, 'manifestHash' | 'executionPlanHash'>;
export type VaultBackend = {
  close?(): void;
  putManyNew(entries: { key: string; value: string }[]): Promise<void>;
  get(key: string): Promise<string | null>;
};
const encode = (text: string) => new TextEncoder().encode(text);
const fail = (): never => { throw new Error('CLOAK_STATE_UNAVAILABLE'); };
const provider = privacyProviders.cloak;
// SDK FIELD_MODULUS. Reject aliases before the SDK reduces commitment inputs modulo the scalar field.
const scalarLimit = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
const scalar = (value: bigint) => typeof value === 'bigint' && value >= 0n && value < scalarLimit;

// Capability preflight only.
// `full`: a Wallet Standard wallet that signs messages and legacy/v0 transactions: every Cloak operation.
// `messages`: FloFi Wallet (BUILD-PRIVACY-008 P06). It signs messages in the browser through Privy, with Privy's confirmation for each
// signature. Its general Wallet Standard adapter remains message-only for Cloak. A separate, reviewed
// managed-deposit context may sign a single validated v0 transaction through Privy, and before it the one
// lookup table that Review counted (BUILD-FLOFI-WALLET-PARITY-MASTER-001 P07).
export function privacyWalletMode(session: SolanaSession): 'full' | 'messages' | null {
  const { wallet, account, chain } = session;
  const base = chain === SOLANA_WALLET_CHAIN && wallet.chains.includes(chain) && wallet.accounts.length === 1 &&
    wallet.accounts[0]?.features.includes('solana:signMessage') === true && account.chains.includes(chain) && account.features.includes('solana:signMessage') &&
    typeof (wallet.features['standard:events'] as { on?: unknown })?.on === 'function' &&
    typeof (wallet.features['solana:signMessage'] as { signMessage?: unknown })?.signMessage === 'function' && isSolanaSessionActive(session);
  if (!base) return null;
  if ((wallet as { isFloFiWallet?: unknown }).isFloFiWallet === true) return 'messages';
  if ((wallet as { isFloFiWallet?: unknown }).isFloFiWallet !== undefined) return null;
  const transaction = wallet.features['solana:signTransaction'] as { supportedTransactionVersions?: readonly unknown[]; signTransaction?: unknown } | undefined;
  const versions = transaction?.supportedTransactionVersions;
  return wallet.accounts[0]!.features.includes('solana:signTransaction') && account.features.includes('solana:signTransaction') &&
    typeof transaction?.signTransaction === 'function' && Array.isArray(versions) && versions.includes(0) && versions.includes('legacy') ? 'full' : null;
}
/**
 * BUILD-FLOFI-CLOAK-ACCESS-CHAT-001 (P01/P02): why `privacyWalletMode` refuses this session, in the person's terms. Diagnosis only: it grants
 * nothing, and every Cloak operation still asks `privacyWalletMode` itself. Null exactly when `privacyWalletMode` is not null.
 * - NETWORK: the session is not on Solana Mainnet.
 * - INACTIVE: the wallet no longer reports this account for FloFi (switched, locked, disconnected or replaced): connect it again.
 * - CAPABILITY: the wallet does not offer what Cloak needs (one connected account, message signing, legacy and v0 transaction signing, change
 *   events), or it is FloFi Wallet's restricted adapter in a context that cannot hold a private account.
 */
export function privacyWalletIssue(session: SolanaSession): 'NETWORK' | 'INACTIVE' | 'CAPABILITY' | null {
  if (privacyWalletMode(session) !== null) return null;
  const { wallet, account, chain } = session;
  if (chain !== SOLANA_WALLET_CHAIN || !Array.isArray(wallet.chains) || !wallet.chains.includes(chain) || !account.chains.includes(chain)) return 'NETWORK';
  if (!isSolanaSessionActive(session)) return 'INACTIVE';
  return 'CAPABILITY';
}
export function compatiblePrivacySession(session: SolanaSession) {
  return privacyWalletMode(session) !== null;
}

// The caller must supply a wallet-unlocked, non-exportable key. No key derivation from public identity.
// Only the browser-local cache is managed here. No method releases a reservation or authorizes spending.
export function bindPrivacyVault(scope: Scope, unlock: Unlock, backend: VaultBackend) {
  const { tenant, accountId, session, expired } = scope;
  const { wallet, account } = session;
  const owner = scope.owner.address;
  const { encryption: key, lookup, ownerPublicKey } = unlock;
  if (!scalar(ownerPublicKey) || ownerPublicKey <= 0n || lookup.extractable || lookup.algorithm.name !== 'HMAC' ||
      (lookup.algorithm as HmacKeyAlgorithm).hash.name !== 'SHA-256' || !lookup.usages.includes('sign')) fail();
  if (!tenant.trim() || !accountId.trim() || scope.owner.chainId !== provider.chain || owner !== account.address ||
      !compatiblePrivacySession(session) || expired.aborted || key.extractable || key.algorithm.name !== 'AES-GCM' ||
      (key.algorithm as AesKeyAlgorithm).length !== 256 || !key.usages.includes('decrypt') || !key.usages.includes('encrypt')) fail();
  let active: Unlock | undefined = { encryption: key, lookup, ownerPublicKey };
  const stop = subscribeSolanaSession(session, () => { active = undefined; });
  const events = wallet.features['standard:events'] as { on(event: 'change', callback: () => void): (() => void) | undefined };
  const unsubscribe = events.on('change', () => { active = undefined; });
  function close() {
    active = undefined;
    expired.removeEventListener('abort', close);
    stop();
    if (typeof unsubscribe === 'function') unsubscribe();
  }
  expired.addEventListener('abort', close, { once: true });
  function current(): Unlock {
    if (!active || scope.session !== session || scope.expired !== expired || expired.aborted || session.wallet !== wallet || session.account !== account || session.account.address !== owner ||
        scope.tenant !== tenant || scope.accountId !== accountId || scope.owner.address !== owner || scope.owner.chainId !== provider.chain ||
        !compatiblePrivacySession(session)) { active = undefined; return fail(); }
    return active;
  }
  const namespace = ['cloak-v2', provider.chain, provider.program, tenant, accountId, owner, ownerPublicKey.toString()];
  const id = async (...parts: string[]) => bytesToBase64(new Uint8Array(
    await crypto.subtle.sign('HMAC', current().lookup, encode(JSON.stringify([...namespace, ...parts])))));
  async function seal(name: string, plaintext: string) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encode(name) }, current().encryption, encode(plaintext));
    return { key: name, value: bytesToBase64(iv) + bytesToBase64(new Uint8Array(data)) };
  }
  async function read(name: string) {
    current();
    const value = await backend.get(name);
    current();
    if (value === null) return null;
    const data = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: base64ToBytes(value.slice(0, 16)).slice(),
      additionalData: encode(name) }, current().encryption, base64ToBytes(value.slice(16)).slice());
    current();
    return new TextDecoder().decode(data);
  }
  async function save(entries: Awaited<ReturnType<typeof seal>>[]) {
    current();
    await backend.putManyNew(entries);
    current();
  }
  function operationIds(operation: Operation) {
    const { manifestHash, executionPlanHash } = operation;
    if (![manifestHash, executionPlanHash].every(hash => typeof hash === 'string' && /^0x[0-9a-f]{64}$/.test(hash))) fail();
    return { manifestHash, executionPlanHash };
  }
  return Object.freeze({
    close,
    async reserve(operation: Operation, inputs: readonly bigint[]) {
      try {
        current();
        const { manifestHash, executionPlanHash } = operationIds(operation);
        if (!Array.isArray(inputs) || new Set(inputs).size !== inputs.length ||
            !inputs.every(input => scalar(input) && input > 0n)) return fail();
        const names = [id('manifest', manifestHash), id('plan', executionPlanHash),
          ...inputs.map(commitment => id('input', commitment.toString()))];
        const entries = await Promise.all(names.map(async name => seal(await name, JSON.stringify([manifestHash, executionPlanHash]))));
        await save(entries);
      } catch { fail(); }
    },
    // Address and account identify this profile even when an extension changes its signature scheme.
    // The value authenticates continuity with the original non-exportable encryption key.
    async checkContinuity() {
      const digest = await crypto.subtle.digest('SHA-256', encode(JSON.stringify(namespace.slice(0, -1))));
      const name = 'profile:' + bytesToBase64(new Uint8Array(digest));
      const prior = await read(name);
      if (prior === null) await save([await seal(name, ownerPublicKey.toString())]);
      else if (prior !== ownerPublicKey.toString()) return fail();
      current();
    },
    async isReserved(commitment: bigint) {
      if (!scalar(commitment) || commitment <= 0n) return fail();
      return await read(await id('input', commitment.toString())) !== null;
    },
    async reconciliation(operation: Operation) {
      try {
        const { manifestHash, executionPlanHash } = operationIds(operation);
        const names = await Promise.all([id('manifest', manifestHash), id('plan', executionPlanHash)]);
        const records = await Promise.all(names.map(read));
        current();
        if (records.every(record => record === null)) return 'NO_LOCAL_RECORD';
        if (records.some(record => record !== JSON.stringify([manifestHash, executionPlanHash]))) return fail();
        return 'RECONCILIATION_REQUIRED';
      } catch { return fail(); }
    },
    // Never import the legacy atRisk collection or the relay's unverified signature as settlement.
    async cacheDiscovered(result: Discovery) {
      try {
        current();
        const sdk = await import('@cloak.dev/sdk');
        const entries = await Promise.all(structuredClone(result.notes).map(async ({ utxo, legacyExposed, requestIndex }) => {
          const { index, mintAddress, commitment, amount, blinding } = utxo;
          if (legacyExposed !== false || requestIndex !== undefined || !provider.assets.some(a => privacyMint(a) === mintAddress) ||
              index === undefined || !Number.isSafeInteger(index) || index < 0 || index > 0xffffffff || commitment === undefined ||
              typeof amount !== 'bigint' || amount <= 0n || amount >= (1n << 64n) || !scalar(blinding) || !scalar(commitment)) return fail();
          // Keep the spending key out of storage, even inside ciphertext. A fresh unlock is required.
          if (utxo.keypair.publicKey !== ownerPublicKey || await sdk.computeUtxoCommitment(utxo) !== commitment) return fail();
          const name = await id('note', mintAddress, String(index));
          const payload = JSON.stringify([index, commitment.toString(), amount.toString(), blinding.toString()]);
          const previous = await read(name);
          if (previous !== null && previous !== payload) return fail();
          return previous === null ? seal(name, payload) : null;
        }));
        const fresh = entries.filter(entry => entry !== null);
        if (fresh.length) await save(fresh);
        current();
      } catch { fail(); }
    },
    // Local integrity check only. A fresh SDK scan and nullifier check are still required.
    async inspectNote(asset: SolanaTokenSymbol, index: number) {
      try {
        const mint = privacyMint(asset);
        const record = await read(await id('note', mint, String(index)));
        if (record === null) return 'RESCAN_REQUIRED';
        const [leaf, commitment, amount, blinding] = JSON.parse(record);
        current();
        if (leaf !== index || ![commitment, amount, blinding].every(value => typeof value === 'string' && /^\d+$/.test(value))) return fail();
        return 'CACHED_UNVERIFIED';
      } catch { return fail(); }
    },
  });
}
/** Immutable checkpoints; IDB add fails on duplicates. Resolve only on transaction completion. */
export function indexedDbVaultBackend(db: IDBDatabase): VaultBackend {
  return {
    close: () => db.close(),
    putManyNew: entries => new Promise<void>((resolve, reject) => {
      const tx = db.transaction('checkpoints', 'readwrite', { durability: 'strict' });
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(new Error('PRIVACY_RESERVATION_CONFLICT'));
      tx.onerror = () => reject(new Error('PRIVACY_RESERVATION_CONFLICT'));
      try { for (const entry of entries) tx.objectStore('checkpoints').add(entry.value, entry.key); }
      catch { tx.abort(); reject(new Error('PRIVACY_RESERVATION_CONFLICT')); }
    }),
    get: key => new Promise<string | null>((resolve, reject) => {
      const tx = db.transaction('checkpoints', 'readonly');
      const request = tx.objectStore('checkpoints').get(key);
      tx.oncomplete = () => typeof request.result === 'string' ? resolve(request.result) : request.result === undefined
        ? resolve(null) : reject(new Error('PRIVACY_STATE_UNREADABLE'));
      tx.onabort = () => reject(new Error('PRIVACY_STATE_UNREADABLE'));
      tx.onerror = () => reject(new Error('PRIVACY_STATE_UNREADABLE'));
    }),
  };
}

export async function openPrivateVault(): Promise<VaultBackend> {
  // No persistent-storage request: that grant covers the whole origin. Everything kept here is disposable
  // and rebuilt from the wallet-derived account and a fresh note-index scan (BUILD-PRIVACY-003 A01).
  if (typeof indexedDB === 'undefined') throw new Error('CLOAK_STORAGE_UNAVAILABLE');
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('flofi-cloak-v2', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('checkpoints');
    request.onsuccess = () => { const db = request.result; db.onversionchange = () => db.close(); resolve(db); };
    request.onerror = () => reject(new Error('PRIVACY_DURABLE_STORAGE_UNAVAILABLE'));
    request.onblocked = () => reject(new Error('PRIVACY_DURABLE_STORAGE_UNAVAILABLE'));
  });
  return indexedDbVaultBackend(db);
}
