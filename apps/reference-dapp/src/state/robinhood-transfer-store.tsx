// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { WalletPendingNotice } from '../components/wallet-pending-notice';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { useWorkflow } from './workflow-store';
import { injected, useBuild009Wallet, type SimulateOptions } from './build009-wallet-store';
import { TRANSFER_NETWORKS } from '../domain/robinhood-transfer-authoring';
import { attachTransferMessage, confirmTransferMessage } from '../app/transfer-message-action';
import { transferMessageFor } from './transfer-message-draft';
import { transferMessageKey } from '../domain/transfer-message';
import { transferBegin, transferHandoff, transferInvalidate, transferObserve, transferRecoverReview, transferReport, transferReview,
  transferSimulate, transferStatus, transferWalletFailure } from '../app/robinhood-transfer-action';
import type { TransferRecord, TransferWalletDiagnostic } from '../server/robinhood-transfer-service';
import { bindFloFiSigning } from '../wallet/flofi-wallet-channel';
import { signingContextOf } from '../wallet/flofi-signing';
import { observeWalletNonce, reviewNonceRefusal } from '../domain/wallet-nonce';
import { OBSERVATION_TIMEOUT_MS, observeUntilSettled } from '../domain/observation-schedule';
import { useDurableRecordSync } from './settlement-sync';

const key = 'gryloo:rh-demo-001:transfer';
const REFUSALS = [4001, 4100, 4200];
/** A request that may have reached the network and has no final outcome yet: `robinhood-transfer-service.ts` `observe` keeps resolving it. */
const UNSETTLED = ['SUBMITTING', 'SUBMISSION_RESULT_UNKNOWN', 'PENDING'];
/**
 * BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001: whether following the run's one attempt can stop. Final: a run verdict other than PENDING
 * (RECONCILED, DIVERGENT), a request proven not submitted, or an attempt that is reconciled or in a final state (CONFIRMED, REVERTED,
 * RECONCILIATION_REQUIRED, CANCELLED, NOT_FOUND). Anything else (a hash awaiting its receipt or confirmations, a relay still settling) is followed.
 */
export function transferFollowSettled(value: TransferRecord): boolean {
  const attempt = value.attempt;
  return value.verdict !== 'PENDING' || value.notSubmitted === true || !attempt || attempt.reconciled || !UNSETTLED.includes(attempt.state);
}
/** A recovered run whose submitted attempt (its hash is known) has no final outcome yet keeps being followed after a reload. */
export function transferFollowable(value: TransferRecord): boolean { return Boolean(value.attempt?.transactionHash) && !transferFollowSettled(value); }
/**
 * BUILD-V2-002 (production 2026-12-09: a confirmed Base Send stayed "0 of 1 actions completed"): an observation failure that says nothing about
 * the transfer itself — a read the network or FloFi did not answer, the run lease held by the worker's own observation, an observation past its
 * bound, or an unclassified browser/network failure. The page keeps following through it on the same schedule instead of stopping with "The
 * last request could not complete". A classified transfer code (a mismatch, a missing run) still ends the follow as before.
 */
export function transferObservationTransient(cause: unknown): boolean {
  const code = cause instanceof Error ? cause.message : '';
  return !/^[A-Z][A-Z0-9_]{2,80}$/.test(code) || ['OBSERVATION_TIMEOUT', 'TRANSFER_BUSY', 'EXECUTION_LEASE_LOST', 'RPC_READ_ABANDONED'].includes(code)
    || /^PUBLIC_RPC_|_UNAVAILABLE$|_TIMEOUT$|_RATE_LIMITED$/.test(code);
}
/**
 * BUILD-V2-002: whether a durable read of the shown run (the worker may have reconciled it after the page stopped following) may replace it:
 * the same run of the same owner, while the shown one has no final outcome, and never an older record (the journal and the observations are
 * append-only, so a late answer is never adopted over a newer one).
 */
export function adoptTransferRead(shown: TransferRecord | null, incoming: TransferRecord): boolean {
  if (!shown || shown.id !== incoming.id || transferFollowSettled(shown)) return false;
  if (shown.review.account.toLowerCase() !== incoming.review.account.toLowerCase()) return false;
  return incoming.journal.entries.length >= shown.journal.entries.length && incoming.observations.length >= shown.observations.length;
}
/** After the wallet returned a hash, a failed observation never reads as "nothing was sent": a classified code keeps its meaning, else unknown. */
function afterHash(cause: unknown): string {
  const code = cause instanceof Error ? cause.message : '';
  return /^TRANSFER_[A-Z0-9_]+$/.test(code) && !/_UNAVAILABLE$|TIMEOUT/.test(code) ? code : 'TRANSFER_SUBMISSION_UNKNOWN_OBSERVE_EXISTING';
}
type Store = { record: TransferRecord | null; busy: boolean; error: string | null; retired: boolean; signing: boolean;
  /** BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001: the submitted request is being followed by itself (read-only); no manual check is offered meanwhile. */
  following: boolean;
  simulate(options?: SimulateOptions): Promise<void>; review(): Promise<void>; execute(): Promise<void>; observe(): Promise<void>; recoverReview(): Promise<void>; switchNetwork(): Promise<void> };
const Context = createContext<Store | null>(null);
function quantity(value: unknown): bigint {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return BigInt(value);
  if (typeof value === 'string' && /^0x(?:0|[1-9a-f][0-9a-f]*)$/i.test(value)) return BigInt(value);
  throw new Error('TRANSFER_WALLET_NONCE_RESPONSE_INVALID');
}
function errorValue(value: unknown): unknown {
  if (!value || typeof value !== 'object') return typeof value === 'string' ? value.slice(0, 512) : value ?? null;
  const v = value as { code?: unknown; message?: unknown };
  return { code: typeof v.code === 'number' || typeof v.code === 'string' ? v.code : null, message: typeof v.message === 'string' ? v.message.slice(0, 512) : null };
}
export function RobinhoodTransferProvider({ children }: { children: ReactNode }) {
  const { runtimeWorkflow } = useWorkflow(), wallet = useBuild009Wallet();
  const [record, setRecord] = useState<TransferRecord | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const [signing, setSigning] = useState(false), [following, setFollowing] = useState<string | null>(null);
  const workflow = runtimeWorkflow as unknown as SemanticWorkflow;
  const latest = useRef(workflow); latest.current = workflow;
  const latestWallet = useRef(wallet); latestWallet.current = wallet;
  const busyRef = useRef(false), operationEpoch = useRef(0);
  // The run currently shown (set with every record the store shows) and whether the provider is mounted: a follow applies only to its own run.
  const shownRun = useRef<string | null>(null), mountedRef = useRef(true);
  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);
  const retired = Boolean(record && JSON.stringify(record.review.workflow) !== JSON.stringify(workflow) &&
    !(workflow.revision === 0 && workflow.nodes.every(n => n.actionType.startsWith('mock-'))));
  function accept(value: TransferRecord) {
    shownRun.current = value.id; setRecord(value);
    const hash = value.attempt?.transactionHash;
    try { window.localStorage.setItem(key, JSON.stringify({ id: value.id, ...hash ? { hash } : {} })); } catch { /* The server journal remains authoritative. */ }
  }
  /**
   * BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001: follows a submitted transfer by itself until its outcome is final (`transferFollowSettled`) on
   * the shared schedule (domain/observation-schedule.ts), instead of one observation and a manual check. Strictly read-only: only the run's
   * `observe` (chain reads and reconciliation of what was already submitted); it never begins, hands off, reports, signs or sends. Each result
   * is applied only while that run is still the one shown, so a newer run is never replaced; it stops on unmount. The manual check stays.
   */
  function follow(id: string) {
    const shown = () => mountedRef.current && shownRun.current === id;
    setFollowing(id);
    return observeUntilSettled(async () => {
      const observed = await transferObserve(id); if (!observed.ok) throw new Error(observed.code);
      if (shown()) accept(observed.value);
      return observed.value;
    }, transferFollowSettled, { active: shown, timeoutMs: OBSERVATION_TIMEOUT_MS, transient: transferObservationTransient }).finally(() => setFollowing(current => current === id ? null : current));
  }
  useEffect(() => {
    let mounted = true;
    try {
      const pointer = JSON.parse(window.localStorage.getItem(key) ?? 'null') as { id?: unknown; hash?: unknown } | null;
      if (pointer && typeof pointer.id === 'string' && /^(rhx|rht|bat|art|ett)-[a-f0-9]{32}$/.test(pointer.id)) (async () => {
        if (typeof pointer.hash === 'string' && /^0x[0-9a-f]{64}$/.test(pointer.hash)) await transferReport(pointer.id as string, { kind: 'HASH', hash: pointer.hash }).catch(() => undefined);
        return transferStatus(pointer.id as string);
      })().then(result => {
        if (!mounted || !result.ok) return;
        shownRun.current = result.value.id; setRecord(result.value);
        // A run that came back with a submitted transfer and no final outcome keeps being followed (read-only), as right after the wallet.
        // A failed follow keeps the recovered pending record; the manual check and the durable worker remain.
        if (transferFollowable(result.value)) void follow(result.value.id).catch(() => undefined);
      }).catch(() => undefined);
    } catch { setError('TRANSFER_RECOVERY_POINTER_INVALID'); }
    return () => { mounted = false; };
  }, []);
  useEffect(() => { if (record && retired && record.authorization) transferInvalidate(record.id).then(r => { if (r.ok) setRecord(r.value); }).catch(() => setError('TRANSFER_AUTHORIZATION_INVALIDATION_FAILED')); }, [record, retired]);
  async function operation(action: () => Promise<void>) {
    if (busyRef.current) return; const epoch = ++operationEpoch.current; busyRef.current = true; setBusy(true); setError(null);
    try { await action(); } catch (cause) { setError(cause instanceof Error ? cause.message : 'TRANSFER_OPERATION_FAILED'); } finally { if (operationEpoch.current === epoch) { busyRef.current = false; setBusy(false); } }
  }
  const unwrap = <T,>(result: { ok: true; value: T } | { ok: false; code: string }): T => { if (!result.ok) throw new Error(result.code); return result.value; };
  async function simulate(options: SimulateOptions = {}) { await operation(async () => {
    // HOTFIX-WORKFLOW-CONCURRENCY-001: a pending transaction never blocks a new, separate simulation; the earlier run keeps being observed
    // server-side and stays listed in Dashboard.
    // BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001: a simulation FloFi starts by itself never opens the wallet selector (no session → the inline error).
    let session = await wallet.session(); if (!session && options.interactive !== false) session = await wallet.connect();
    if (!session) throw new Error('TRANSFER_WALLET_REQUIRED');
    const snapshot = latest.current, value = unwrap(await transferSimulate(snapshot, session.account));
    if (latest.current !== snapshot) throw new Error('TRANSFER_SEMANTIC_REVISION_CHANGED');
    accept(value);
  }); }
  async function review() { await operation(async () => {
    if (!record || retired) throw new Error('TRANSFER_SIMULATION_REQUIRED');
    accept(unwrap(await transferReview(record.id, record.review.commitment, latest.current)));
  }); }
  async function observe() { await operation(async () => { if (!record) throw new Error('TRANSFER_RUN_MISSING'); accept(unwrap(await transferObserve(record.id))); }); }
  async function recoverReview() { await operation(async () => { if (!record) throw new Error('TRANSFER_RUN_MISSING'); accept(unwrap(await transferRecoverReview(record.id))); }); }
  /** The reviewed transaction's chain (else the authored node's) is the only network the wallet is asked to switch to. */
  const chainHexOf = (chain: string | undefined) => Object.values(TRANSFER_NETWORKS).find(profile => profile.chain === chain)?.chainHex as '0xb626' | '0xaa36a7' | '0x1237' | '0x2105' | undefined;
  async function switchNetwork() { await operation(async () => {
    const target = chainHexOf(record?.review.chain ?? latest.current.nodes.find(n => n.actionType === 'asset.transfer')?.chainId);
    if (!target) throw new Error('TRANSFER_REVIEW_REQUIRED');
    await wallet.switchTo(target);
  }); }
  async function execute() { await operation(async () => {
    const epoch = operationEpoch.current;
    if (!record || retired || record.authorization !== record.review.commitment) throw new Error('TRANSFER_REVIEW_REQUIRED');
    let session = await wallet.session(); if (!session) session = await wallet.connect();
    if (!session) throw new Error('TRANSFER_WALLET_REQUIRED');
    const reviewedChain = record.review.transaction.chainId.toLowerCase();
    if (chainHexOf(record.review.chain) !== reviewedChain || session.chainId !== reviewedChain) throw new Error('TRANSFER_WRONG_CHAIN');
    if (session.account !== record.review.account) throw new Error('TRANSFER_WRONG_ACCOUNT');
    const provider = injected(); if (!provider) throw new Error('TRANSFER_WALLET_REQUIRED');
    const snapshot = latest.current;
    if (JSON.stringify(snapshot) !== JSON.stringify(record.review.workflow)) throw new Error('TRANSFER_SEMANTIC_REVISION_CHANGED');
    const diagnostic: TransferWalletDiagnostic = { invoked: false, calls: [], code: 'TRANSFER_WALLET_PREFLIGHT' };
    const request = async (method: string, params: unknown[] = []) => {
      const call: TransferWalletDiagnostic['calls'][number] = { method, ...method === 'eth_sendTransaction' ? { submission: true } : {} }; diagnostic.calls.push(call);
      try { const result = await provider.request({ method, ...params.length ? { params } : {} }); call.result = typeof result === 'string' ? result.slice(0, 200) : null; return result; }
      catch (cause) { call.error = errorValue(cause); throw cause; }
    };
    // Read-only session checks before and after the durable preparation; any change fails closed.
    const validateSession = async () => {
      const accounts = await request('eth_accounts'), chain = await request('eth_chainId'), pending = await request('eth_getTransactionCount', [session.account, 'pending']);
      if (JSON.stringify(latest.current) !== JSON.stringify(snapshot)) throw new Error('TRANSFER_SEMANTIC_REVISION_CHANGED');
      if (injected() !== provider) throw new Error('TRANSFER_WALLET_PROVIDER_CHANGED');
      if (!Array.isArray(accounts) || typeof accounts[0] !== 'string' || accounts[0].toLowerCase() !== session.account) throw new Error('TRANSFER_WRONG_ACCOUNT');
      if (typeof chain !== 'string' || chain.toLowerCase() !== reviewedChain) throw new Error('TRANSFER_WRONG_CHAIN');
      // BUILD-P0-MAINNET-EXECUTION-RELIABILITY: the classified pre-send check (domain/wallet-nonce.ts); a lagging wallet view is re-read (bounded).
      let first: unknown = '0x' + quantity(pending).toString(16);
      const evidence = await observeWalletNonce({ reviewed: BigInt(record.review.nonce), read: async () => { if (first !== undefined) { const value = first; first = undefined; return value; }
        return request('eth_getTransactionCount', [session.account, 'pending']); }, stillCurrent: async () => {
        if (JSON.stringify(latest.current) !== JSON.stringify(snapshot)) throw new Error('TRANSFER_SEMANTIC_REVISION_CHANGED');
        if (injected() !== provider) throw new Error('TRANSFER_WALLET_PROVIDER_CHANGED');
        const again = await request('eth_accounts'), chainAgain = await request('eth_chainId');
        if (!Array.isArray(again) || typeof again[0] !== 'string' || again[0].toLowerCase() !== session.account) throw new Error('TRANSFER_WRONG_ACCOUNT');
        if (typeof chainAgain !== 'string' || chainAgain.toLowerCase() !== reviewedChain) throw new Error('TRANSFER_WRONG_CHAIN'); } });
      // Compared with the Review's nonce: a higher wallet count is worded neutrally (the Review may simply be stale); unreadable keeps its code.
      const refusal = reviewNonceRefusal('TRANSFER', evidence, 'RESPONSE_INVALID'); if (refusal) throw new Error(refusal);
    };
    let prepared = false;
    // V2-UX-TRANSFERS-002: the step's private message, if the sender wrote one (never part of the workflow or the transaction).
    const transferNode = snapshot.nodes.find(n => n.actionType === 'asset.transfer');
    const message = transferNode ? transferMessageFor(transferMessageKey(snapshot.workflowId, transferNode.nodeId)) : null;
    try {
      await validateSession();
      // Kept with this run before anything is prepared or the wallet opens: a refusal (not available here, invalid, …) stops this transfer with
      // nothing sent. A transfer without a message never reaches this.
      if (message) unwrap(await attachTransferMessage({ runId: record.id, sender: session.account, recipient: record.review.recipient, chain: record.review.chain, text: message }));
      const begin = unwrap(await transferBegin(record.id, session.account, snapshot)); accept(begin.record); prepared = true;
      await validateSession();
      accept(unwrap(await transferHandoff(record.id)));
      if (latestWallet.current.account !== session.account || latestWallet.current.chainId !== session.chainId) throw new Error('TRANSFER_WRONG_ACCOUNT');
      if (JSON.stringify(latest.current) !== JSON.stringify(snapshot) || injected() !== provider) throw new Error('TRANSFER_SEMANTIC_REVISION_CHANGED');
      // The sole submission point, reachable only from the owner's Execute click. The wallet assigns the reviewed nonce.
      setSigning(true); diagnostic.invoked = true; busyRef.current = false; setBusy(false);
      const { from, to, value, data, chainId, gas, maxFeePerGas, maxPriorityFeePerGas } = begin.transaction;
      let hash: unknown;
      // BUILD-FLOFI-AUTH-WALLETS-001: FloFi Wallet signs only for the reviewed run it is told about (no effect on any other wallet).
      bindFloFiSigning(provider, signingContextOf(record.id, 'robinhood-transfer'));
      try { hash = await request('eth_sendTransaction', [{ from, to, value, data, chainId, gas, maxFeePerGas, maxPriorityFeePerGas }]); } finally { setSigning(false); }
      if (typeof hash !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(hash)) throw new Error('TRANSFER_SUBMISSION_UNKNOWN');
      try { window.localStorage.setItem(key, JSON.stringify({ id: record.id, hash: hash.toLowerCase() })); } catch { /* Reported to the server next. */ }
      accept(unwrap(await transferReport(record.id, { kind: 'HASH', hash: hash.toLowerCase() })));
    } catch (cause) {
      const send = diagnostic.calls.find(c => c.submission), sendError = send?.error as { code?: unknown } | undefined;
      const refused = Boolean(send) && send!.result === undefined && typeof sendError?.code === 'number' && REFUSALS.includes(sendError.code);
      if (refused) diagnostic.rejectionCode = sendError!.code as number;
      diagnostic.code = refused ? 'TRANSFER_REJECTED' : !diagnostic.invoked ? (cause instanceof Error && /^TRANSFER_[A-Z0-9_]+$/.test(cause.message) ? cause.message : 'TRANSFER_RPC_ERROR_BEFORE_WALLET_SUBMISSION') : 'TRANSFER_SUBMISSION_UNKNOWN';
      if (prepared && (!diagnostic.invoked || refused)) {
        const failure = await transferWalletFailure(record.id, diagnostic); if (failure.ok) accept(failure.value);
        throw new Error(diagnostic.code, { cause });
      }
      if (diagnostic.invoked) {
        // The request may have reached the network: never resend, only observe.
        const report = await transferReport(record.id, { kind: 'UNKNOWN', code: diagnostic.code }); if (report.ok) accept(report.value);
        throw new Error('TRANSFER_SUBMISSION_UNKNOWN_OBSERVE_EXISTING', { cause });
      }
      throw cause;
    }
    // BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001: the owner's one wallet confirmation is followed to its final outcome by itself (read-only;
    // see `follow`), not observed once and left to a manual check. Busy was cleared before the wallet, so the follow blocks no other action.
    // A failure keeps the honest pending record; its message is shown only while this run and this operation are still the current ones.
    const id = record.id;
    await follow(id).catch(cause => { if (operationEpoch.current === epoch && mountedRef.current && shownRun.current === id) setError(afterHash(cause)); });
    // The message becomes readable by the recipient once FloFi's own record of this run shows it reconciled (read server-side; idempotent).
    if (message) await confirmTransferMessage({ runId: id, sender: session.account }).catch(() => undefined);
  }); }
  // BUILD-V2-002: once the page's own follow has ended without a final outcome (its schedule ran out, or it ended on a failure), the durable
  // worker keeps reconciling the submitted transfer. The page re-reads the run's DURABLE record (`status`: no chain read, no observation) while it
  // is visible, so a reconciliation that lands later reaches the execution card, progress and history without "Check status" (the manual check
  // stays). A final answer also clears the notice of a request that could not complete: the recorded outcome now answers it.
  useDurableRecordSync<TransferRecord>({ record, busy: () => busyRef.current, epoch: () => operationEpoch.current, visible: () => shownRun.current,
    due: shown => Boolean(shown && following !== shown.id && transferFollowable(shown)),
    adopt: adoptTransferRead, read: shown => transferStatus(shown.id),
    accept: value => { accept(value); if (transferFollowSettled(value)) setError(null); } });
  return <Context.Provider value={{ record, busy, error, retired, signing, following: following !== null && following === record?.id, simulate, review, execute, observe, recoverReview, switchNetwork }}>
    {signing && <WalletPendingNotice/>}
    <div data-transfer-wallet-pending={signing ? 'true' : undefined}>{children}</div></Context.Provider>;
}
export function useRobinhoodTransfer() { const value = useContext(Context); if (!value) throw new Error('TRANSFER_PROVIDER_MISSING'); return value; }
