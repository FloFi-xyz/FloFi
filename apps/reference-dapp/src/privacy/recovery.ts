// SPDX-License-Identifier: AGPL-3.0-only
import { JUPITER_SOLANA_MAINNET } from '@defi-workflow-engine/action-registry';
import * as sdk from '@cloak.dev/sdk';
import { base64ToBytes } from '../wallet/solana-wallet';
import { inspectCloakMainnet, privacyMint, privacyProviders } from './provider';
import type { CloakAccount } from './account';
import { currentPrivacyScope } from './session';

const provider = privacyProviders.cloak;
const unavailable = (): never => { throw new Error('CLOAK_BALANCE_UNAVAILABLE'); };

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

/** A fresh, verified scan: the balance to show and the unspent notes an operation may select from. */
export type AccountScan = Awaited<ReturnType<typeof totalRecovered>> & {
  /** Unspent and not reserved: what a new operation may select. */
  readonly notes: readonly sdk.Utxo[];
  /** Every unspent commitment the index lists, reserved or not: what reconciliation compares against. */
  readonly unspent: ReadonlySet<string>;
};

/**
 * Note-index discovery for an unlocked account. Spent notes are dropped by the SDK against the nullifiers the shared
 * index pages publish; the only RPC call is one finalized read of the public trees, so owned nullifiers never reach
 * a public RPC from here. Reserved inputs (an operation in flight) are counted apart and never offered again.
 */
export async function scanAccount(account: CloakAccount): Promise<AccountScan> {
  try {
    const { owner, nk } = account.keys();
    const expired = account.expired;
    const network = await inspectCloakMainnet();
    account.check();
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
    account.check();
    if (!treesRead) return unavailable();
    const reserved = (commitment: bigint) => account.journal.isReserved(commitment);
    const result = await totalRecovered(scan, reserved);
    await account.vault.cacheDiscovered(scan);
    if (await currentPrivacyScope() !== account.accountId) return unavailable();
    account.check();
    const spendable: sdk.Utxo[] = [];
    for (const { utxo } of scan.notes) if (!await reserved(utxo.commitment!)) spendable.push(utxo);
    return { ...result, notes: spendable, unspent: new Set(scan.notes.map(({ utxo }) => utxo.commitment!.toString())) };
  } catch { return unavailable(); }
}
