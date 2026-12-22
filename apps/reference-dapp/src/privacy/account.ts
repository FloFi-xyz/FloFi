// SPDX-License-Identifier: AGPL-3.0-only
import * as sdk from '@cloak.dev/sdk';
import { base64ToBytes, bytesToBase64, signSolanaMessage, subscribeSolanaSession, type SolanaSession } from '../wallet/solana-wallet';
import { privacyProviders } from './provider';
import { bindPrivacyVault, compatiblePrivacySession, openPrivateVault } from './vault';
import { bindJournal, openJournalStore, type Journal, type JournalCrypto, type JournalStore } from './journal';
import { journalRemote, syncedJournalStore, uploadDeviceJournal, type JournalMode } from './journal-sync';
import { currentPrivacyScope } from './session';

const provider = privacyProviders.cloak;
const bytes = (value: string) => new TextEncoder().encode(value);
const locked = (): never => { throw new Error('CLOAK_ACCOUNT_LOCKED'); };
const stage = (code: string): never => { throw new Error(code); };
/** The codes that name what stopped an unlock: Cloak's stages, and (BUILD-FLOFI-WALLET-PARITY-MASTER-001, P07) FloFi Wallet's own refusals. */
const named = (cause: unknown): cause is Error => cause instanceof Error && /^(?:CLOAK|FLOFI_WALLET)_[A-Z_]+$/.test(cause.message);
/** An unlocked account forgets its keys after this long without an operation. */
export const UNLOCK_IDLE_MS = 10 * 60 * 1000;

// The two account signatures are spending credentials. Never return them to a client component,
// reuse them for sign-in, or pass them to any server action, RPC, relay, model, channel or telemetry.
async function walletKey(session: SolanaSession, check: () => void) {
  const key = await crypto.subtle.importKey('raw', sdk.addressBytes(session.account.address).slice(), 'Ed25519', false, ['verify']);
  const sign = async () => {
    check();
    let encoded: string;
    // BUILD-PRIVACY-009: a declined prompt, an invalid response and a non-deterministic wallet are different stages for the person.
    try { encoded = await signSolanaMessage(session, sdk.CLOAK_ACCOUNT_MESSAGE, 'CLOAK'); }
    catch (cause) {
      check();
      // FloFi Wallet reports a refusal as FLOFI_WALLET_REJECTED, which the SDK's classifier may not know.
      const rejected = sdk.isWalletRejection(cause) || cause instanceof Error && /^FLOFI_WALLET_REJECTED\b|user rejected|user denied/i.test(cause.message);
      return stage(rejected ? 'CLOAK_SIGNATURE_REJECTED' : named(cause) && cause.message !== 'FLOFI_WALLET_SIGNATURE_UNKNOWN' ? cause.message : 'CLOAK_SIGNATURE_FAILED');
    }
    const decoded = base64ToBytes(encoded);
    const signature = decoded.slice();
    decoded.fill(0);
    try {
      check();
      // The wallet signed something other than the exact account message (for example an off-chain message envelope).
      if (!await crypto.subtle.verify('Ed25519', key, signature, bytes(sdk.CLOAK_ACCOUNT_MESSAGE))) return stage('CLOAK_SIGNATURE_INVALID');
      return sdk.spendKeyFromSignature('solana', signature);
    } finally { signature.fill(0); }
  };
  const first = await sign();
  try {
    const second = await sign();
    try {
      // Cloak derives the account from the signature: a wallet whose two signatures differ cannot hold a Cloak account.
      if (first.length !== 32 || first.some((value, i) => value !== second[i])) return stage('CLOAK_SIGNATURE_NONDETERMINISTIC');
      check();
      return first.slice();
    } finally { second.fill(0); }
  } finally { first.fill(0); }
}

export async function cacheKeys(secret: Uint8Array, scope: string) {
  const raw = secret.slice();
  const root = await crypto.subtle.importKey('raw', raw, 'HKDF', false, ['deriveKey']).finally(() => raw.fill(0));
  const derive = (purpose: string) => ({ name: 'HKDF', hash: 'SHA-256', salt: bytes(scope), info: bytes('flofi/cloak/cache/v1/' + purpose) });
  const encryption = await crypto.subtle.deriveKey(derive('encryption'), root, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const lookup = await crypto.subtle.deriveKey(derive('lookup'), root, { name: 'HMAC', hash: 'SHA-256', length: 256 }, false, ['sign']);
  return { encryption, lookup };
}

export function journalCrypto(keys: { encryption: CryptoKey; lookup: CryptoKey }, namespace: readonly string[]): JournalCrypto {
  return {
    async name(...parts) {
      const mac = await crypto.subtle.sign('HMAC', keys.lookup, bytes(JSON.stringify(['journal-v1', ...namespace, ...parts])));
      return bytesToBase64(new Uint8Array(mac)).replace(/[+/=]/g, c => c === '+' ? '-' : c === '/' ? '_' : '');
    },
    async seal(name, plaintext) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: bytes(name) }, keys.encryption, bytes(plaintext));
      return bytesToBase64(iv) + bytesToBase64(new Uint8Array(data));
    },
    async open(name, sealed) {
      const data = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: base64ToBytes(sealed.slice(0, 16)).slice(), additionalData: bytes(name) },
        keys.encryption, base64ToBytes(sealed.slice(16)).slice());
      return new TextDecoder().decode(data);
    },
  };
}

export type IndexCursorStore = {
  load(): Promise<sdk.NoteIndexCursor | undefined>;
  save(cursor: sdk.NoteIndexCursor): Promise<void>;
  clear(): Promise<void>;
};
/** Largest sealed cursor kept; a larger one (an unusually long carried list) is simply not stored and the next scan starts at page 0. */
const CURSOR_LIMIT = 512 * 1024;
/** Device-only, disposable: losing it only means the next scan starts at page 0. */
export const CURSOR_DATABASE = 'flofi-cloak-cursor-v1';
export function sealedCursorStore(store: Pick<JournalStore, 'get' | 'put' | 'delete'>, sealing: JournalCrypto): IndexCursorStore {
  const key = () => sealing.name('index-cursor', 'v2');
  return {
    async load() {
      const name = await key(), sealed = await store.get(name);
      if (sealed === null) return undefined;
      try {
        const cursor = JSON.parse(await sealing.open(name, sealed)) as sdk.NoteIndexCursor;
        // The SDK validates the cursor in full and ignores an unusable one; this only drops the obviously foreign.
        return cursor && typeof cursor === 'object' && cursor.v === 2 ? cursor : undefined;
      } catch { await store.delete([name]).catch(() => undefined); return undefined; }
    },
    async save(cursor) {
      const text = JSON.stringify(cursor);
      if (text.length > CURSOR_LIMIT) return;
      const name = await key();
      await store.put(name, await sealing.seal(name, text));
    },
    async clear() { await store.delete([await key()]); },
  };
}

export type CloakAccount = {
  readonly address: string;
  readonly accountId: string;
  readonly session: SolanaSession;
  /** This account's own `cloak_` receive address: its UTXO public key and X25519 delivery key. */
  readonly receiveAddress: string;
  readonly journal: Journal;
  readonly sealing: JournalCrypto;
  /** `account`: the sealed journal is on the FloFi account (every device of this wallet sees it). `device`: this browser only. */
  readonly journalMode: JournalMode;
  readonly vault: ReturnType<typeof bindPrivacyVault>;
  /** BUILD-PRIVACY-009 P07: the note-index resume point, sealed under this account's keys, on this device only (never synced). */
  readonly indexCursor: IndexCursorStore;
  readonly expired: AbortSignal;
  /** The keys for one call, after confirming the same wallet, account and FloFi profile are still active. */
  keys(): { readonly owner: sdk.UtxoKeypair; readonly nk: Uint8Array };
  /** Throws when the wallet, account, chain or FloFi profile changed, or the unlock expired. */
  check(): void;
  touch(): void;
  lock(): void;
};

/**
 * One explicit unlock: the wallet signs Cloak's account message twice, both signatures verify locally and derive the
 * same spend key. The UTXO keypair and `nk` live only in this object, in memory, and are dropped on lock.
 */
export async function unlockCloakAccount(session: SolanaSession, accountId: string, signal: AbortSignal): Promise<CloakAccount> {
  const { wallet, account } = session, address = account.address;
  const controller = new AbortController();
  const expired = AbortSignal.any([signal, controller.signal]);
  const check = () => {
    if (expired.aborted || session.wallet !== wallet || session.account !== account || session.account.address !== address ||
        !compatiblePrivacySession(session)) return locked();
  };
  if (!/^[\w-]{32}$/.test(accountId) || await currentPrivacyScope().catch(() => null) !== accountId) return stage('CLOAK_SESSION_CHANGED');
  check();
  const stop = subscribeSolanaSession(session, () => controller.abort());
  const off = (wallet.features['standard:events'] as { on(name: 'change', callback: () => void): (() => void) | undefined }).on('change', () => controller.abort());
  let secret: Uint8Array | undefined, keys: { owner: sdk.UtxoKeypair; nk: Uint8Array } | undefined;
  let checkpoints: Awaited<ReturnType<typeof openPrivateVault>> | undefined, records: Awaited<ReturnType<typeof openJournalStore>> | undefined;
  let idle: ReturnType<typeof setTimeout> | undefined, cursorStore: JournalStore | undefined;
  const release = () => {
    clearTimeout(idle);
    keys?.nk.fill(0);
    keys = undefined;
    for (const close of [stop, off, checkpoints?.close, records?.close, cursorStore?.close]) { try { if (typeof close === 'function') close(); } catch { /* keep releasing */ } }
  };
  expired.addEventListener('abort', release, { once: true });
  try {
    try { [checkpoints, records] = await Promise.all([openPrivateVault(), openJournalStore()]); }
    catch { return stage('CLOAK_STORAGE_UNAVAILABLE'); }
    secret = await walletKey(session, check);
    const owner = await sdk.deriveUtxoKeypairFromSpendKey(secret);
    const nk = sdk.getNkFromUtxoPrivateKey(owner.privateKey);
    const cache = await cacheKeys(secret, accountId);
    check();
    keys = { owner, nk };
    const vault = bindPrivacyVault({ tenant: location.origin, accountId, session, expired, owner: { address, chainId: provider.chain } },
      { ...cache, ownerPublicKey: owner.publicKey }, checkpoints);
    // A different key for the same wallet and account on this device: the wallet changed how it signs (CLOAK_ACCOUNT_CONTINUITY).
    try { await vault.checkContinuity(); } catch { check(); return stage('CLOAK_ACCOUNT_CONTINUITY'); }
    const sealing = journalCrypto(cache, [provider.chain, provider.program, location.origin, accountId, address, owner.publicKey.toString()]);
    const remote = journalRemote(accountId);
    let synced: Awaited<ReturnType<typeof syncedJournalStore>>, journal: Journal;
    try {
      synced = await syncedJournalStore(records, remote);
      if (synced.mode === 'account') {
        for (const namespace of ['journal','workflows']) await uploadDeviceJournal(records, (await sealing.name(namespace)) + ':', remote);
      }
      journal = bindJournal(synced.store, sealing);
      await journal.prune();
    } catch { check(); return stage('CLOAK_JOURNAL_UNAVAILABLE'); }
    // Its own disposable database: "Delete private history" removes every wallet's cursor on this device at once (forgetCloakRecords).
    const cursors = cursorStore = await openJournalStore(CURSOR_DATABASE).catch(() => undefined);
    const indexCursor = cursors ? sealedCursorStore(cursors, sealing) : { load: async () => undefined, save: async () => undefined, clear: async () => undefined };
    const receiveAddress = sdk.encodeCloakAddress({ version: 2, utxoPubkey: owner.publicKey, viewingPubkey: sdk.deriveViewingKeyFromNk(nk).publicKey });
    const touch = () => { clearTimeout(idle); idle = setTimeout(() => controller.abort(), UNLOCK_IDLE_MS); };
    touch();
    return Object.freeze({ address, accountId, session, receiveAddress, journal, sealing, journalMode: synced.mode, vault, indexCursor, expired, check, touch,
      keys() { check(); if (!keys) return locked(); touch(); return keys; },
      lock: () => controller.abort() });
  } catch (cause) {
    controller.abort();
    throw named(cause) ? cause : new Error('CLOAK_ACCOUNT_LOCKED');
  } finally { secret?.fill(0); }
}
