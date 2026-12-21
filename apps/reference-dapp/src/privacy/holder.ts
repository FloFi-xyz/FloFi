// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { useSyncExternalStore } from 'react';
import type { SolanaSession } from '../wallet/solana-wallet';
import type { CloakAccount } from './account';
import type { AccountScan } from './recovery';
import type { BatchItem, BatchPlan, OperationIntent, OperationPlan, ExecutionProgress } from './operations';
import type { OperationRecord } from './journal';
import { trackPrivateOperation } from './activity';

/**
 * BUILD-PRIVACY-003/004: one unlocked Cloak account per tab, shared by Portfolio and Chat so both review and execute
 * through the same operations. Load this module only behind the FLOFI_CLOAK_REVISION build gate: it pulls in the SDK.
 */
export type CloakView = {
  readonly status: 'locked' | 'unlocking' | 'ready' | 'refreshing' | 'failed';
  readonly address: string | null;
  readonly receiveAddress: string | null;
  readonly scan: AccountScan | null;
  readonly records: readonly OperationRecord[];
  readonly code: string | null;
  /**
   * BUILD-PRIVACY-009 P01: where the last attempt stopped. `unlock`: the signatures, local storage or journal (the account is locked again).
   * `scan`: the account is unlocked but the balance could not be verified (Solana read, Cloak index or verification); Refresh retries the
   * scan without asking the wallet again. Codes and stages only: never a key, signature, note, balance or address.
   */
  readonly stage: 'unlock' | 'scan' | null;
  readonly journalMode: 'account' | 'device' | null;
  /** BUILD-PRIVACY-010 P07: the person chose session-linked Solana reads for this unlocked account (privacy/rpc.ts). Ends with the lock. */
  readonly linkedReads: boolean;
};
const LOCKED: CloakView = Object.freeze({ status: 'locked', address: null, receiveAddress: null, scan: null, records: [], code: null, stage: null, journalMode: null, linkedReads: false });
let view: CloakView = LOCKED, account: CloakAccount | null = null;
const listeners = new Set<() => void>();
const set = (next: Partial<CloakView>) => { view = Object.freeze({ ...view, ...next }); for (const listener of listeners) listener(); };
const codeOf = (cause: unknown) => cause instanceof Error && /^[A-Z][A-Z0-9_]{2,80}$/.test(cause.message) ? cause.message : 'CLOAK_UNAVAILABLE';

export function useCloak(): CloakView {
  return useSyncExternalStore(listener => { listeners.add(listener); return () => listeners.delete(listener); }, () => view, () => LOCKED);
}
export function cloakAccountFor(address: string) { return account && account.address === address ? account : null; }

/**
 * BUILD-CLOAK-AUTHORIZATION-HOTFIX-001 (P01): whether the unlocked wallet may fund a deposit for the signed-in FloFi account (the server's
 * read of the same rule the execution gate applies). `managed`: FloFi Wallet (provider-held, linked by the provider, never by a proof here).
 * Null while no account is unlocked or after it changed during the read. Reads only: nothing is linked, signed or recorded.
 */
export async function depositWalletStatus(): Promise<{ readonly address: string; readonly scope: string; readonly status: import('../app/cloak-execution-action').CloakDepositWallet;
  readonly managed: boolean; readonly walletName: string } | null> {
  const current = account;
  if (!current || current.expired.aborted) return null;
  const { cloakDepositWalletStatus } = await import('../app/cloak-execution-action');
  const status = await cloakDepositWalletStatus(current.accountId, current.address).catch(() => 'UNAVAILABLE' as const);
  // FloFi Wallet is told by its own marker, not by whether its session is momentarily active.
  const managed = (current.session.wallet as { isFloFiWallet?: unknown }).isFloFiWallet === true;
  return current === account && !current.expired.aborted
    ? { address: current.address, scope: current.accountId, status, managed, walletName: current.session.wallet.name } : null;
}

/**
 * P01: whether `address` is still the unlocked account's wallet in the provider itself (the Wallet Standard account list, read now), not in a
 * React state that may not have caught up with a switch made while the wallet was asked something.
 */
export async function unlockedWalletLive(address: string): Promise<boolean> {
  const current = cloakAccountFor(address);
  if (!current || current.expired.aborted) return false;
  const { isSolanaSessionActive } = await import('../wallet/solana-wallet');
  return current === account && isSolanaSessionActive(current.session);
}

/**
 * BUILD-FLOFI-PRODUCT-EVOLUTION-001 (P10): fetches the code an unlock and its first balance read run (the account derivation with the SDK, the
 * note recovery, the operations) before the person asks, so the click waits only for the wallet and the reads. Code only: no key, signature,
 * account or network read is involved, and the unlock itself is unchanged. A failed fetch is retried by the unlock's own import.
 */
let preloaded = false;
export function preloadCloak() {
  if (preloaded) return;
  preloaded = true;
  void Promise.all([import('./account'), import('./recovery'), import('./operations')]).catch(() => { preloaded = false; });
}

let unlockEpoch = 0;
let pendingUnlock: AbortController | null = null;
export function lockCloak() {
  unlockEpoch++;
  // A wallet may still show its current prompt. Ignore its answer and stop before requesting another one.
  pendingUnlock?.abort();
  pendingUnlock = null;
  account?.lock();
  account = null;
  set(LOCKED);
}

async function load(target: CloakAccount) {
  const [{ scanAccount }, { reconcileOpen }] = await Promise.all([import('./recovery'), import('./operations')]);
  const scan = await scanAccount(target);
  const settled = await reconcileOpen(target, scan);
  // A released reservation frees notes the first scan held back: scan once more so they are spendable again.
  const fresh = settled.some(record => ['FAILED', 'CANCELLED', 'REFUNDED'].includes(record.state)) ? await scanAccount(target) : scan;
  return { scan: fresh, records: await target.journal.list() };
}

export async function unlockCloak(session: SolanaSession, scope: string, signal: AbortSignal) {
  if (account && account.accountId === scope && account.address === session.account.address && !account.expired.aborted) return;
  lockCloak();
  const epoch = unlockEpoch;
  const cancel = new AbortController();
  pendingUnlock = cancel;
  const invalidate = () => { cancel.abort(); if (epoch === unlockEpoch) lockCloak(); };
  window.addEventListener('pagehide', invalidate, { once: true, signal: cancel.signal });
  set({ status: 'unlocking', code: null });
  try {
    const { unlockCloakAccount } = await import('./account');
    if (cancel.signal.aborted) return;
    const next = await unlockCloakAccount(session, scope, AbortSignal.any([signal,cancel.signal]));
    if (epoch !== unlockEpoch) { next.lock(); cancel.abort(); return; }
    next.expired.addEventListener('abort', () => { cancel.abort(); if (account === next) { account = null; set(LOCKED); } }, { once: true });
    account = next;
    set({ status: 'refreshing', address: next.address, receiveAddress: next.receiveAddress, journalMode: next.journalMode });
  } catch (cause) {
    cancel.abort();
    if (epoch !== unlockEpoch) return;
    account?.lock(); account = null;
    set({ ...LOCKED, status: 'failed', code: codeOf(cause), stage: 'unlock' });
    return;
  } finally {
    if (pendingUnlock === cancel) pendingUnlock = null;
  }
  // The keys stay unlocked when only the scan fails: the person retries with Refresh instead of signing twice again.
  await refreshCloak();
}

/** The person's explicit choice after a sign-in wall refused cookie-free reads: reads carry the session until this account locks. */
export async function linkCloakReads() {
  const current = account;
  if (!current || current.expired.aborted) return;
  const { allowLinkedReads } = await import('./rpc');
  if (current !== account || current.expired.aborted) return;
  allowLinkedReads(current.expired, current.accountId);
  set({ linkedReads: true });
  await refreshCloak();
}

let scanEpoch = 0;
export async function refreshCloak() {
  const current = account;
  if (!current) return;
  const epoch = ++scanEpoch;
  set({ status: 'refreshing', code: null, stage: null });
  try { const loaded = await load(current); if (current === account && epoch === scanEpoch) set({ ...loaded, status: 'ready', code: null, stage: null }); }
  catch (cause) {
    if (account !== current || epoch !== scanEpoch) return;
    // The history is this device's own record and needs no scan: an operation that just ended is listed even when the read after it failed.
    const records = await current.journal.list().catch(() => null);
    if (account !== current || epoch !== scanEpoch) return;
    // Never show balances or spendable notes from an earlier scan as current after a failed one.
    set({ status: 'ready', scan: null, ...records ? { records } : {}, code: codeOf(cause), stage: current.expired.aborted ? 'unlock' : 'scan' });
  }
}

export async function prepareCloak(intent: OperationIntent, source: { scan: AccountScan; wallet: string; maximum?: bigint }) {
  const current = account;
  let scan = view.scan;
  if (!current || !scan) throw new Error('CLOAK_ACCOUNT_LOCKED');
  if (current.address !== source.wallet || source.scan !== scan || view.status !== 'ready') throw new Error('CLOAK_REVIEW_CHANGED');
  current.touch();
  const { prepareOperation, spendableInOne, selectInputs } = await import('./operations');
  if (source.maximum !== undefined && intent.kind !== 'deposit') {
    // Reconcile and reread the notes before accepting a percentage of the displayed balance.
    await refreshCloak();
    if (account !== current || !view.scan || view.status !== 'ready') throw new Error('CLOAK_REVIEW_CHANGED');
    scan = view.scan;
    const asset = intent.kind === 'swap' ? 'SOL' : intent.asset;
    if (intent.kind !== 'withdraw' && spendableInOne(scan.notes, asset) !== source.maximum)
      throw new Error('CLOAK_REVIEW_CHANGED');
  }
  const prepared = await prepareOperation(current, scan, intent, source.maximum);
  // A concurrent claim can reserve an input after the scan, including a note used to compute a
  // percentage but not selected for this smaller spend. Authorization still claims atomically.
  const inputs = new Set(prepared.inputs);
  if (source.maximum !== undefined && intent.kind !== 'deposit') {
    const gross = spendableInOne(scan.notes, prepared.asset);
    for (const note of selectInputs(scan.notes, prepared.asset, gross) ?? []) inputs.add(note);
  }
  for (const note of inputs) if (await current.journal.isReserved(note.commitment!)) throw new Error('CLOAK_INPUT_RESERVED');
  if (current !== account || scan !== view.scan || view.status !== 'ready') throw new Error('CLOAK_REVIEW_CHANGED');
  current.check();
  return { prepared, reviewedScan: scan };
}

/** Asks every pre-journal refusal of these plans (expiry, pause, a reserved input, the same payment still open) without recording anything. */
export async function admitCloak(plans: readonly OperationPlan[]): Promise<void> {
  const current = account;
  if (!current) throw new Error('CLOAK_ACCOUNT_LOCKED');
  const { admitOperation } = await import('./operations');
  for (const plan of plans) await admitOperation(current, plan);
}

export async function executeCloak(plan: OperationPlan, progress?: ExecutionProgress, batchId?: string): Promise<OperationRecord> {
  const current = account;
  if (!current) throw new Error('CLOAK_ACCOUNT_LOCKED');
  const { executeOperation } = await import('./operations');
  try { return await trackPrivateOperation(() => executeOperation(current, plan, progress, batchId)); }
  finally { if (account === current) void refreshCloak(); }
}

/**
 * Deletes this account's Cloak records on this device. Funds are unaffected: the account is derived again from the
 * wallet signature and the note index. While an operation may still have moved funds this is refused unless confirmed.
 */
export async function forgetCloakRecords(includeOpen: boolean) {
  const current = account;
  if (!current) throw new Error('CLOAK_ACCOUNT_LOCKED');
  const removed = await current.journal.forget({ includeOpen });
  await current.indexCursor.clear().catch(() => undefined);
  // The note cache and continuity pin are disposable for every account on this device; the next unlock rebuilds them.
  lockCloak();
  for (const name of ['flofi-cloak-v2', 'flofi-cloak-cursor-v1']) await new Promise<void>(resolve => {
    const request = indexedDB.deleteDatabase(name);
    request.onsuccess = request.onerror = request.onblocked = () => resolve();
  });
  return removed;
}

export async function prepareCloakBatch(asset: 'SOL' | 'USDC' | 'USDT' | 'BRS', items: readonly BatchItem[]): Promise<BatchPlan> {
  const current = account, scan = view.scan;
  if (!current || !scan) throw new Error('CLOAK_ACCOUNT_LOCKED');
  current.touch();
  const { prepareBatch } = await import('./operations');
  return prepareBatch(current, scan, asset, items);
}

export async function executeCloakBatch(batch: BatchPlan, progress?: (index: number, record: OperationRecord | null) => void) {
  const current = account;
  if (!current) throw new Error('CLOAK_ACCOUNT_LOCKED');
  const { executeBatch } = await import('./operations');
  try { return await trackPrivateOperation(() => executeBatch(current, batch, progress)); }
  finally { if (account === current) void refreshCloak(); }
}
