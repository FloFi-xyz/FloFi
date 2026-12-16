// SPDX-License-Identifier: AGPL-3.0-only
import { JUPITER_SOLANA_MAINNET } from '@defi-workflow-engine/action-registry';
import * as sdk from '@cloak.dev/sdk';
import { base64ToBytes, signSolanaMessage, subscribeSolanaSession, type SolanaSession } from '../wallet/solana-wallet';
import { inspectCloakMainnet, privacyMint, privacyProviders } from './provider';
import { bindPrivacyVault, compatiblePrivacySession, openPrivateVault } from './vault';
import { currentPrivacyScope } from './session';

const provider = privacyProviders.cloak;
const bytes = (value: string) => new TextEncoder().encode(value);
const unavailable = (): never => { throw new Error('CLOAK_BALANCE_UNAVAILABLE'); };

// The two account signatures are spending credentials. Never return them to a client component,
// reuse them for sign-in, or pass them to any server action, RPC, relay or telemetry.
async function walletKey(session: SolanaSession, check: () => void) {
  const key = await crypto.subtle.importKey('raw', sdk.addressBytes(session.account.address).slice(), 'Ed25519', false, ['verify']);
  const sign = async () => {
    check();
    const decoded = base64ToBytes(await signSolanaMessage(session, sdk.CLOAK_ACCOUNT_MESSAGE, 'CLOAK'));
    const signature = decoded.slice();
    decoded.fill(0);
    try {
      check();
      if (!await crypto.subtle.verify('Ed25519', key, signature, bytes(sdk.CLOAK_ACCOUNT_MESSAGE))) return unavailable();
      return sdk.spendKeyFromSignature('solana', signature);
    } finally { signature.fill(0); }
  };
  const first = await sign();
  try {
    const second = await sign();
    try {
      if (first.length !== 32 || first.some((value, i) => value !== second[i])) return unavailable();
      check();
      return first.slice();
    } finally { second.fill(0); }
  } finally { first.fill(0); }
}

async function cacheKeys(secret: Uint8Array, scope: string) {
  const raw = secret.slice();
  const root = await crypto.subtle.importKey('raw', raw, 'HKDF', false, ['deriveKey']).finally(() => raw.fill(0));
  const derive = (purpose: string) => ({ name: 'HKDF', hash: 'SHA-256', salt: bytes(scope), info: bytes('flofi/cloak/cache/v1/' + purpose) });
  const encryption = await crypto.subtle.deriveKey(derive('encryption'), root, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const lookup = await crypto.subtle.deriveKey(derive('lookup'), root, { name: 'HMAC', hash: 'SHA-256', length: 256 }, false, ['sign']);
  return { encryption, lookup };
}

export async function totalRecovered(scan: sdk.RecoverNotesFromIndexResult, reservedInput: (value: bigint) => Promise<boolean>) {
  if (scan.atRisk.length || scan.warnings.length || scan.stats.conflicts || scan.stats.pendingDropped || scan.stats.skipped ||
      scan.stats.dropped || !scan.stats.items || !Number.isSafeInteger(scan.pending) || scan.pending < 0) return unavailable();
  for (const asset of provider.assets) {
    const tree = scan.cursor.trees[privacyMint(asset)];
    if (!tree || tree.mismatch !== false || tree.verified !== tree.frontier.nextIndex) return unavailable();
  }
  const amounts = { SOL: 0n, USDC: 0n, USDT: 0n };
  const reserved = { ...amounts };
  const seen = new Set<bigint>();
  const leaves = new Set<string>();
  for (const { utxo, legacyExposed, requestIndex } of scan.notes) {
    const { mintAddress, index, commitment, amount } = utxo;
    const asset = provider.assets.find(symbol => privacyMint(symbol) === mintAddress);
    const leaf = mintAddress + ':' + index;
    if (!asset || legacyExposed !== false || requestIndex !== undefined || index === undefined || !Number.isSafeInteger(index) || index < 0 ||
        typeof commitment !== 'bigint' || commitment <= 0n || typeof amount !== 'bigint' || amount <= 0n || amount >= (1n << 64n) ||
        seen.has(commitment) || leaves.has(leaf) || index >= scan.cursor.trees[mintAddress]!.frontier.nextIndex) return unavailable();
    seen.add(commitment);
    leaves.add(leaf);
    const bucket = await reservedInput(commitment) ? reserved : amounts;
    bucket[asset] += amount;
  }
  return { amounts, reserved, pendingCount: scan.pending };
}

export async function readPrivateBalance(session: SolanaSession, accountId: string, signal: AbortSignal) {
  const { wallet, account } = session;
  const address = account.address;
  const controller = new AbortController();
  const expired = AbortSignal.any([signal, controller.signal, AbortSignal.timeout(120000)]);
  const revoke = () => controller.abort();
  const check = () => {
    if (expired.aborted || session.wallet !== wallet || session.account !== account || session.account.address !== address ||
        !compatiblePrivacySession(session)) return unavailable();
  };
  let close: (() => void) | undefined, stop: (() => void) | undefined, off: (() => void) | undefined;
  let secret: Uint8Array | undefined, nk: Uint8Array | undefined;
  let storage: Awaited<ReturnType<typeof openPrivateVault>> | undefined;
  try {
    check();
    if (!/^[\w-]{32}$/.test(accountId)) return unavailable();
    stop = subscribeSolanaSession(session, revoke);
    off = (wallet.features['standard:events'] as { on(name: 'change', callback: () => void): () => void }).on('change', revoke);
    if (await currentPrivacyScope() !== accountId) return unavailable();
    const network = await inspectCloakMainnet();
    check();
    if (!await navigator.storage.persisted() && !await navigator.storage.persist()) return unavailable();
    storage = await openPrivateVault();
    secret = await walletKey(session, check);
    const owner = await sdk.deriveUtxoKeypairFromSpendKey(secret);
    nk = sdk.getNkFromUtxoPrivateKey(owner.privateKey);
    const keys = await cacheKeys(secret, accountId);
    check();
    const vault = bindPrivacyVault({ tenant: location.origin, accountId, session, expired, owner: { address, chainId: provider.chain } },
      { ...keys, ownerPublicKey: owner.publicKey }, storage);
    close = vault.close;
    await vault.checkContinuity();
    const rpc = sdk.createCloakRpc(JUPITER_SOLANA_MAINNET.rpc);
    // Limit discovery to one identical public tree lookup for every user. Never send a set
    // of owned nullifier addresses to a public RPC, which would link this user's future spends.
    // SDK 0.2.26 checks spent status against nullifiers published in the shared index pages and reads
    // only the trees. Refuse every other RPC method so an SDK change cannot start per-user lookups.
    let treesRead = false;
    const connection = new Proxy(rpc, { get(target, prop, receiver) {
      if (prop !== 'getMultipleAccounts') {
        const value = Reflect.get(target, prop, receiver);
        return typeof value === 'function' ? unavailable : value;
      }
      return (addresses: readonly string[]) => ({ async send() {
        if (treesRead || addresses.length !== network.pools.length || network.pools.some((pool, i) => pool.merkleTree !== addresses[i])) return unavailable();
        const response = await rpc.getMultipleAccounts(network.pools.map(pool => pool.merkleTree),
          { encoding: 'base64', commitment: 'finalized', minContextSlot: BigInt(network.slot) }).send({ abortSignal: expired });
        if (response.value.length !== addresses.length) return unavailable();
        for (const tree of response.value) {
          if (!tree || tree.executable || tree.owner !== provider.program) return unavailable();
          const data = base64ToBytes(tree.data[0]);
          // SDK 0.2.26 readTreeAccountFrontier rejects truncated history or an invalid leaf count
          // by silently treating the account as absent. Refuse an incomplete result instead.
          if (data.length < 40 + (sdk.MERKLE_TREE_HEIGHT + 1 + 100) * 32 + 8 ||
              new DataView(data.buffer, data.byteOffset, data.byteLength).getBigUint64(32, true) > 1n << BigInt(sdk.MERKLE_TREE_HEIGHT)) return unavailable();
        }
        treesRead = true;
        return response;
      } });
    } });
    const scan = await sdk.recoverNotesFromIndex({ connection, programId: sdk.CLOAK_PROGRAM_ID, relayUrl: sdk.CLOAK_PRODUCTION_RELAY_URL,
      ownerUtxoKeypair: owner, viewingKeyNk: nk, poolMints: provider.assets.map(asset => sdk.toAddress(privacyMint(asset))), signal: expired });
    check();
    if (!treesRead) return unavailable();
    const result = await totalRecovered(scan, vault.isReserved);
    await vault.cacheDiscovered(scan);
    if (await currentPrivacyScope() !== accountId) return unavailable();
    check();
    return result;
  } catch { return unavailable(); }
  finally {
    secret?.fill(0); nk?.fill(0);
    for (const release of [close, storage?.close, stop, off]) {
      try { if (typeof release === 'function') release(); } catch { /* keep releasing the rest */ }
    }
  }
}
