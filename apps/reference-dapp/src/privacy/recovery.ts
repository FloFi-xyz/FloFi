// SPDX-License-Identifier: AGPL-3.0-only
import * as sdk from '@cloak.dev/sdk';
import { base64ToBytes } from '../wallet/solana-wallet';
import { inspectCloakMainnetCached, privacyMint, privacyProviders } from './provider';
import type { CloakAccount } from './account';
import { currentPrivacyScope } from './session';
import { cloakRpc, readFailureCode, retryRead } from './rpc';

const provider = privacyProviders.cloak;
/** Thrown by a stage; the code names the stage that failed and nothing else (no key, note, amount, address or signature). */
export class CloakScanError extends Error {}
const stop = (code: string): never => { throw new CloakScanError(code); };
const unverified = (): never => stop('CLOAK_BALANCE_UNVERIFIED');

/** Counts only, for the local diagnostic line. Never sent anywhere. */
export type ScanDiagnostics = {
  /** Index entries the SDK skipped as malformed or unmatchable (treated as not this wallet's, per the SDK contract). */
  readonly skipped: number;
  /** Leaves the index assigned two commitments to; the SDK keeps the stream the chain authenticates. */
  readonly conflicts: number;
  /** This wallet's candidates rejected for good (not reproducible, wrong leaf or owner). Never counted as balance. */
  readonly dropped: number;
  /** Legacy-exposed notes (owner key derivable from the viewing base). Never counted: they need a migration FloFi does not offer. */
  readonly legacy: number;
  readonly pages: number;
  readonly items: number;
  readonly ms: number;
  /** True when the scan resumed from this device's sealed cursor instead of downloading the index from page 0. */
  readonly incremental: boolean;
};

/**
 * What a verified scan may count, following the SDK's own trust model (`recoverNotesFromIndex`): a returned note opened under this account's
 * keys, reproduces its commitment under this account's owner key, and sits at a leaf the chain's tree account authenticates; spent status
 * comes from the index's nullifiers, and every spend still runs the SDK's on-chain nullifier preflight.
 *
 * BUILD-PRIVACY-009 P01: earlier acceptance also refused the whole balance for conditions that say nothing about this account's notes:
 *  - a note at or past the CURSOR's frontier. The cursor's frontier is the stream up to an 8-page-aligned resume point, not the verified
 *    tree, so every note deposited within the newest pages of the index made the balance "unavailable";
 *  - `verified !== frontier.nextIndex` in that cursor, which is not the verification bound of returned notes;
 *  - any malformed index entry, leaf conflict, rejected candidate, empty index or warning: global or adversary-triggerable conditions the
 *    SDK documents as non-fatal ("one bad entry never aborts a run"), so a single public entry blocked every account.
 * Those are now counted in diagnostics. Still refused: a pool tree missing from the result or disproved by the chain, and any returned note
 * that is not a canonical, owner-held, known-mint note with a unique commitment and leaf. Legacy-exposed notes are reported, never counted.
 * An empty verified account is a zero balance.
 */
export async function totalRecovered(scan: sdk.RecoverNotesFromIndexResult, reservedInput: (value: bigint) => Promise<boolean>) {
  if (!Number.isSafeInteger(scan.pending) || scan.pending < 0) return unverified();
  for (const asset of provider.assets) {
    const tree = scan.cursor?.trees?.[privacyMint(asset)];
    if (!tree || tree.mismatch !== false) return stop('CLOAK_TREE_UNVERIFIED');
  }
  const amounts = { SOL: 0n, USDC: 0n, USDT: 0n, BRS: 0n };
  const reserved = { ...amounts };
  const seen = new Set<bigint>();
  const leaves = new Set<string>();
  for (const { utxo, legacyExposed, requestIndex } of scan.notes) {
    const { mintAddress, index, commitment, amount } = utxo;
    const asset = provider.assets.find(symbol => privacyMint(symbol) === mintAddress);
    const leaf = mintAddress + ':' + index;
    if (!asset || legacyExposed !== false || requestIndex !== undefined || index === undefined || !Number.isSafeInteger(index) || index < 0 ||
        typeof commitment !== 'bigint' || commitment <= 0n || typeof amount !== 'bigint' || amount <= 0n || amount >= (1n << 64n) ||
        seen.has(commitment) || leaves.has(leaf)) return unverified();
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
  /** When this scan started (this device's clock): reconciliation may conclude from a missing note only in a scan started late enough. */
  readonly at: number;
  readonly diagnostics: ScanDiagnostics;
};

/** Maps an SDK index failure to its stage. Codes only. */
export function indexFailure(cause: unknown): string {
  if (cause instanceof CloakScanError) return cause.message;
  if (cause instanceof sdk.NoteIndexHeadBehindError) return 'CLOAK_INDEX_BEHIND';
  if (cause instanceof sdk.NoteIndexFormatError) return 'CLOAK_INDEX_INVALID';
  const name = cause instanceof Error ? cause.name : '';
  if (name === 'AbortError' || name === 'TimeoutError') return 'CLOAK_SCAN_INTERRUPTED';
  // A fetch the browser refused outright (offline, blocked by policy or an extension) is a TypeError without a status.
  if (cause instanceof TypeError) return 'CLOAK_INDEX_UNREACHABLE';
  return 'CLOAK_INDEX_UNAVAILABLE';
}

/** The tree accounts' minimum size the pinned SDK reads (height, frontier, root, 100-root history, root index). */
const TREE_BYTES = 40 + (sdk.MERKLE_TREE_HEIGHT + 1 + 100) * 32 + 8;
/** Upper bound for one scan: a first download of the whole index on a slow connection. Later scans resume from the cursor. */
export const SCAN_TIMEOUT_MS = 180_000;

/**
 * Note-index discovery for an unlocked account. Spent notes are dropped by the SDK against the nullifiers the shared index pages publish; the
 * only RPC call is one finalized read of the public trees, identical for every user, so owned nullifiers never leave the browser from here.
 * Reserved inputs (an operation in flight) are counted apart and never offered again. Failures throw a stage code (CloakScanError).
 */
export async function scanAccount(account: CloakAccount): Promise<AccountScan> {
  const at = Date.now();
  const { owner, nk } = account.keys();
  const signal = AbortSignal.any([account.expired, AbortSignal.timeout(SCAN_TIMEOUT_MS)]);
  const rpc = cloakRpc();
  let network: Awaited<ReturnType<typeof inspectCloakMainnetCached>>;
  try { network = await inspectCloakMainnetCached(rpc, retryRead); }
  catch (cause) { return stop(cause instanceof Error && /^CLOAK_[A-Z_]+$/.test(cause.message) ? cause.message : 'CLOAK_RPC_UNAVAILABLE'); }
  account.check();
  // Limit discovery to one identical public tree lookup for every user. Never send a set of owned nullifier addresses to an RPC, which
  // would link this user's future spends. SDK 0.2.26 checks spent status against nullifiers published in the shared index pages and reads
  // only the trees. Refuse every other RPC method so an SDK change cannot start per-user lookups. Not an RPC endpoint itself: the read goes
  // through FloFi's same-origin route (privacy/rpc.ts).
  let treesRead = false, treeFailure: string | null = null;
  const chainLeaves = new Map<string, number>();
  const connection = new Proxy(rpc, { get(target, prop, receiver) {
    if (prop !== 'getMultipleAccounts') {
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? () => stop('CLOAK_RPC_METHOD_REFUSED') : value;
    }
    return (addresses: readonly string[]) => ({ async send() {
      const refuse = (code: string): never => { treeFailure = code; return stop(code); };
      if (treesRead || addresses.length !== network.pools.length || network.pools.some((pool, i) => pool.merkleTree !== addresses[i])) return refuse('CLOAK_RPC_METHOD_REFUSED');
      let response: Awaited<ReturnType<ReturnType<typeof rpc.getMultipleAccounts>['send']>>;
      try {
        response = await retryRead(() => rpc.getMultipleAccounts(network.pools.map(pool => sdk.toAddress(pool.merkleTree)),
          { encoding: 'base64', commitment: 'finalized', minContextSlot: BigInt(network.slot) }).send({ abortSignal: signal }), signal);
      } catch (cause) { return refuse(readFailureCode(cause)); }
      if (response.value.length !== addresses.length) return refuse('CLOAK_TREE_UNAVAILABLE');
      for (const [i, tree] of response.value.entries()) {
        if (!tree || tree.executable || tree.owner !== provider.program) return refuse('CLOAK_TREE_UNAVAILABLE');
        const data = base64ToBytes(tree.data[0]);
        // SDK 0.2.26 readTreeAccountFrontier rejects truncated history or an invalid leaf count by silently treating the account as
        // absent. Refuse an incomplete result instead.
        const leaves = data.length < TREE_BYTES ? -1n : new DataView(data.buffer, data.byteOffset, data.byteLength).getBigUint64(32, true);
        if (leaves < 0n || leaves > 1n << BigInt(sdk.MERKLE_TREE_HEIGHT)) return refuse('CLOAK_TREE_UNAVAILABLE');
        chainLeaves.set(privacyMint(network.pools[i]!.asset), Number(leaves));
      }
      treesRead = true;
      return response;
    } });
  } });
  const cursor = await account.indexCursor.load();
  const recover = (from: sdk.NoteIndexCursor | undefined) => sdk.recoverNotesFromIndex({ connection, programId: sdk.CLOAK_PROGRAM_ID,
    relayUrl: sdk.CLOAK_PRODUCTION_RELAY_URL, ownerUtxoKeypair: owner, viewingKeyNk: nk,
    poolMints: provider.assets.map(asset => sdk.toAddress(privacyMint(asset))), signal, ...from ? { cursor: from } : {} });
  let scan: sdk.RecoverNotesFromIndexResult;
  try {
    try { scan = await recover(cursor); }
    catch (cause) {
      // A stale CDN edge can serve a head behind this device's cursor; the SDK discarded nothing. Retry once with the same cursor.
      if (!(cause instanceof sdk.NoteIndexHeadBehindError) || signal.aborted) throw cause;
      await new Promise(resolve => setTimeout(resolve, 2_000));
      scan = await recover(cursor);
    }
  } catch (cause) {
    if (account.expired.aborted) return stop('CLOAK_ACCOUNT_LOCKED');
    return stop(treeFailure ?? (signal.aborted ? 'CLOAK_SCAN_TIMEOUT' : indexFailure(cause)));
  }
  account.check();
  if (!treesRead) return stop('CLOAK_TREE_UNAVAILABLE');
  // Defense in depth: the SDK returns only notes below the prefix the chain authenticated, which never exceeds the finalized leaf count
  // read above. A note at or past that count is shown as pending verification, never counted or offered for spending.
  const beyond = scan.notes.filter(({ utxo }) => utxo.index === undefined || utxo.index >= (chainLeaves.get(utxo.mintAddress) ?? 0));
  if (beyond.length) scan = { ...scan, notes: scan.notes.filter(note => !beyond.includes(note)), pending: scan.pending + beyond.length };
  const reserved = (commitment: bigint) => account.journal.isReserved(commitment);
  const result = await totalRecovered(scan, reserved);
  try { await account.vault.cacheDiscovered(scan); } catch { return unverified(); }
  // The cursor holds which index items are this account's: sealed under the account keys, on this device only.
  await account.indexCursor.save(scan.cursor).catch(() => undefined);
  if (await currentPrivacyScope() !== account.accountId) return stop('CLOAK_ACCOUNT_LOCKED');
  account.check();
  const spendable: sdk.Utxo[] = [];
  for (const { utxo } of scan.notes) if (!await reserved(utxo.commitment!)) spendable.push(utxo);
  const { skipped, conflicts, dropped, pages, items, ms } = scan.stats;
  return { ...result, notes: spendable, at, unspent: new Set(scan.notes.map(({ utxo }) => utxo.commitment!.toString())),
    diagnostics: { skipped, conflicts, dropped, legacy: scan.atRisk.length, pages, items, ms, incremental: cursor !== undefined } };
}
