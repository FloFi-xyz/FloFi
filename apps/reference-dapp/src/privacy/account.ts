// SPDX-License-Identifier: AGPL-3.0-only
import * as sdk from '@cloak.dev/sdk';
import { base64ToBytes, bytesToBase64, signSolanaMessage, subscribeSolanaSession, type SolanaSession } from '../wallet/solana-wallet';
import { privacyProviders } from './provider';
import { bindPrivacyVault, compatiblePrivacySession, openPrivateVault } from './vault';
import { bindJournal, openJournalStore, type Journal, type JournalCrypto } from './journal';
import { journalRemote, syncedJournalStore, uploadDeviceJournal, type JournalMode } from './journal-sync';
import { currentPrivacyScope } from './session';

const provider = privacyProviders.cloak;
const bytes = (value: string) => new TextEncoder().encode(value);
const locked = (): never => { throw new Error('CLOAK_ACCOUNT_LOCKED'); };
/** An unlocked account forgets its keys after this long without an operation. */
export const UNLOCK_IDLE_MS = 10 * 60 * 1000;

// The two account signatures are spending credentials. Never return them to a client component,
// reuse them for sign-in, or pass them to any server action, RPC, relay, model, channel or telemetry.
async function walletKey(session: SolanaSession, check: () => void) {
  const key = await crypto.subtle.importKey('raw', sdk.addressBytes(session.account.address).slice(), 'Ed25519', false, ['verify']);
  const sign = async () => {
    check();
    const decoded = base64ToBytes(await signSolanaMessage(session, sdk.CLOAK_ACCOUNT_MESSAGE, 'CLOAK'));
    const signature = decoded.slice();
    decoded.fill(0);
    try {
      check();
      if (!await crypto.subtle.verify('Ed25519', key, signature, bytes(sdk.CLOAK_ACCOUNT_MESSAGE))) return locked();
      return sdk.spendKeyFromSignature('solana', signature);
    } finally { signature.fill(0); }
  };
  const first = await sign();
  try {
    const second = await sign();
    try {
      if (first.length !== 32 || first.some((value, i) => value !== second[i])) return locked();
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
  if (!/^[\w-]{32}$/.test(accountId) || await currentPrivacyScope() !== accountId) return locked();
  check();
  const stop = subscribeSolanaSession(session, () => controller.abort());
  const off = (wallet.features['standard:events'] as { on(name: 'change', callback: () => void): (() => void) | undefined }).on('change', () => controller.abort());
  let secret: Uint8Array | undefined, keys: { owner: sdk.UtxoKeypair; nk: Uint8Array } | undefined;
  let checkpoints: Awaited<ReturnType<typeof openPrivateVault>> | undefined, records: Awaited<ReturnType<typeof openJournalStore>> | undefined;
  let idle: ReturnType<typeof setTimeout> | undefined;
  const release = () => {
    clearTimeout(idle);
    keys?.nk.fill(0);
    keys = undefined;
    for (const close of [stop, off, checkpoints?.close, records?.close]) { try { if (typeof close === 'function') close(); } catch { /* keep releasing */ } }
  };
  expired.addEventListener('abort', release, { once: true });
  try {
    [checkpoints, records] = await Promise.all([openPrivateVault(), openJournalStore()]);
    secret = await walletKey(session, check);
    const owner = await sdk.deriveUtxoKeypairFromSpendKey(secret);
    const nk = sdk.getNkFromUtxoPrivateKey(owner.privateKey);
    const cache = await cacheKeys(secret, accountId);
    check();
    keys = { owner, nk };
    const vault = bindPrivacyVault({ tenant: location.origin, accountId, session, expired, owner: { address, chainId: provider.chain } },
      { ...cache, ownerPublicKey: owner.publicKey }, checkpoints);
    await vault.checkContinuity();
    const sealing = journalCrypto(cache, [provider.chain, provider.program, location.origin, accountId, address, owner.publicKey.toString()]);
    const remote = journalRemote(accountId);
    const synced = await syncedJournalStore(records, remote);
    if (synced.mode === 'account') {
      for (const namespace of ['journal','workflows']) await uploadDeviceJournal(records, (await sealing.name(namespace)) + ':', remote);
    }
    const journal = bindJournal(synced.store, sealing);
    await journal.prune();
    const receiveAddress = sdk.encodeCloakAddress({ version: 2, utxoPubkey: owner.publicKey, viewingPubkey: sdk.deriveViewingKeyFromNk(nk).publicKey });
    const touch = () => { clearTimeout(idle); idle = setTimeout(() => controller.abort(), UNLOCK_IDLE_MS); };
    touch();
    return Object.freeze({ address, accountId, session, receiveAddress, journal, sealing, journalMode: synced.mode, vault, expired, check, touch,
      keys() { check(); if (!keys) return locked(); touch(); return keys; },
      lock: () => controller.abort() });
  } catch (cause) {
    controller.abort();
    throw cause instanceof Error && /^CLOAK_[A-Z_]+$/.test(cause.message) ? cause : new Error('CLOAK_ACCOUNT_LOCKED');
  } finally { secret?.fill(0); }
}
