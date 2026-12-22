// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { WalletPendingNotice } from '../components/wallet-pending-notice';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { solanaLendingProfile } from '@defi-workflow-engine/action-registry';
import { solanaLendingFullRepayCeiling, type SolanaLendingDiscovery } from '@defi-workflow-engine/reference-compiler';
import { useWorkflow } from './workflow-store';
import { useJupiter } from './jupiter-store';
import { signWithSolanaWallet, type SolanaWalletChain } from '../wallet/solana-wallet';
import { readSolanaLendingPositionsAction, solanaLendingCall, type SolanaLendingActionResult } from '../app/solana-lending-action';
import { lendingProtocolOf, isSolanaLendingProtocol, solanaLendingDetails, solanaLendingNodes, type SolanaLendingDetails,
  type SolanaLendingProtocolId } from '../domain/solana-lending-authoring';
import type { SolanaLendingBegin, SolanaLendingRecord, SolanaLendingWalletDiagnostic } from '../server/solana-lending-service';
import { bindFloFiSigning } from '../wallet/flofi-wallet-channel';
import { floFiWalletMessage, signingContextOf } from '../wallet/flofi-signing';
import { OBSERVATION_TIMEOUT_MS, observationTransient, observeUntilSettled } from '../domain/observation-schedule';
import { useRunRecordSync } from './settlement-sync';
import { forgetSolanaLendingMarkets } from './solana-lending-reads';
import { deploymentCapability } from './capability-snapshot';

/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the Solana lending runtime in the browser (Kamino Lend and Jupiter Lend on Solana mainnet-beta). The
 * protocol comes from the workflow's own node (its adapter), or from the run id of a recovered run (`kamino-…` / `jlend-…`). Journal, recovery and
 * evidence live on the server; this store keeps a pointer to the current run and mirrors the Solana transfer store:
 *
 *   simulate (read-only) → review (the owner accepts exactly this commitment) → execute: begin (PREPARED is durable before any wallet request) →
 *   ONE Wallet Standard `solana:signTransaction` of the reviewed bytes → submit (FloFi verifies the exact bytes and the owner's signature, then
 *   broadcasts once) → observe until settled (read-only; an unknown outcome is observed, never resent).
 *
 * It signs with the product's one Solana session, never connects by itself, never signs automatically, and refuses a wallet that is not the
 * reviewed owner on the reviewed cluster.
 */
const key = 'flofi:solana-lending';
const WALLET_CHAIN: SolanaWalletChain = 'solana:mainnet';
const ID: Readonly<Record<SolanaLendingProtocolId, RegExp>> = { 'kamino-lend': /^kamino-[a-f0-9]{32}$/, 'jupiter-lend': /^jlend-[a-f0-9]{32}$/ };
/** The protocol a run id belongs to (its namespace), or null. */
export const solanaLendingProtocolOfRun = (id: string): SolanaLendingProtocolId | null =>
  ID['kamino-lend'].test(id) ? 'kamino-lend' : ID['jupiter-lend'].test(id) ? 'jupiter-lend' : null;
const prefixOf = (protocol: SolanaLendingProtocolId | null) => protocol ? solanaLendingProfile(protocol)?.codePrefix ?? 'SOLANA_LENDING' : 'SOLANA_LENDING';
const flowOf = (protocol: SolanaLendingProtocolId) => solanaLendingProfile(protocol)?.flow ?? protocol;
/** A Repay all refused for its ceiling: the ceiling FloFi proposes from the owner's current debt (raw units of the repaid asset), when it could be read. */
export type SolanaLendingRequiredCeiling = { readonly code: string; readonly units: string; readonly decimals: number; readonly symbol: string };
type Store = { record: SolanaLendingRecord | null; owner: string | null; protocol: SolanaLendingProtocolId | null; network: 'Solana'; walletChain: SolanaWalletChain;
  busy: boolean; error: string | null; retired: boolean; recovered: boolean; executionEnabled: boolean; signing: boolean;
  /**
   * A submit of the current run was attempted from this page but its answer never arrived and the server could not yet be read: the attempt is not
   * shown as merely prepared (it may have been sent); only Observe is offered, which settles it from the durable record.
   */
  submitAttempted: boolean;
  /** The ceiling a refused Repay all needs (from the owner's current debt), or null. */
  requiredCeiling: SolanaLendingRequiredCeiling | null;
  /**
   * Whether this deployment's answer about a protocol's flow (`info`) has arrived; until then its availability is unknown, never "not available".
   * A sequence waits for it before its first step is simulated.
   */
  availabilityKnown(protocol: SolanaLendingProtocolId): boolean;
  /**
   * Whether this deployment serves an owner-executed operation of the protocol: its flow is on (not `off`) AND owner execution is enabled. A flow that
   * is off, read-only (live without the owner-execution approval) or whose `info` could not be read is not served (fail closed).
   */
  served(protocol: SolanaLendingProtocolId): boolean;
  connect(): Promise<void>; simulate(): Promise<void>; review(): Promise<void>; execute(): Promise<void>; observe(): Promise<void> };
const Context = createContext<Store | null>(null);
/** An attempt that may still land: only observed (by its signature), never resent. */
export const solanaLendingUnresolved = (record: SolanaLendingRecord | null) =>
  Boolean(record?.attempt && record.verdict === 'PENDING' && ['SUBMITTING', 'SUBMISSION_RESULT_UNKNOWN', 'PENDING'].includes(record.attempt.state));
function walletCode(cause: unknown, prefix: string): string {
  const value = cause as { code?: unknown; name?: unknown; message?: unknown } | null;
  return value && (value.code === 4001 || /reject|declin|denied|cancel/i.test(String(value.name ?? '') + String(value.message ?? ''))) ? `${prefix}_WALLET_REJECTED` : `${prefix}_WALLET_SIGN_FAILED`;
}
/** FloFi Wallet's own refusal code (`FLOFI_WALLET_*` with an owner-facing sentence), kept as it is for the panel, or null. */
const floFiCode = (cause: unknown) => cause instanceof Error && cause.message.startsWith('FLOFI_WALLET_') && floFiWalletMessage(cause.message) ? cause.message : null;
const REPAY_CEILING_REFUSALS: ReadonlySet<string> = new Set(['JUPITER_LEND_REPAY_CEILING_INSUFFICIENT', 'KAMINO_LEND_REPAY_CEILING_BELOW_DEBT']);
/**
 * The ceiling a refused Repay all needs: the owner's current debt in the step's market (read-only position discovery) with FloFi's proposed headroom
 * (`solanaLendingFullRepayCeiling`, the same value every "Repay all" proposal uses). Null when the position is not exactly identified or holds no debt.
 */
export function solanaLendingRepayCeilingFrom(discovery: Pick<SolanaLendingDiscovery, 'positions'> | null | undefined, step: SolanaLendingDetails, code: string):
  SolanaLendingRequiredCeiling | null {
  const positions: SolanaLendingDiscovery['positions'] = Array.isArray(discovery?.positions) ? discovery!.positions : [];
  if (step.action !== 'repay') return null;
  const explicit = step.position !== 'DEFAULT' ? step.position : null;
  const debts = positions.flatMap((found): string[] => {
    if (found.protocol !== step.protocol) return [];
    const view = found.view;
    if (view.model === 'JUPITER_VAULT' && found.marketId === step.marketId && (!explicit || view.position === explicit)) return [view.debt.amount];
    if (view.model === 'KAMINO_OBLIGATION' && (!explicit || view.obligation === explicit))
      return view.borrows.filter(borrow => borrow.reserve === step.market).map(borrow => borrow.amount);
    return [];
  });
  if (debts.length !== 1 || !/^[1-9][0-9]{0,77}$/.test(debts[0]!)) return null;
  try {
    return { code, units: solanaLendingFullRepayCeiling(step.protocol, BigInt(debts[0]!)).toString(), decimals: step.asset.decimals, symbol: step.asset.symbol };
  } catch { return null; }
}
const bounded = (cause: unknown) => { try { const v = cause as Record<string, unknown>; return { name: String(v?.name ?? ''), code: typeof v?.code === 'number' ? v.code : null, message: String(v?.message ?? cause).slice(0, 500) }; } catch { return { message: 'unreadable' }; } };
/** The flow's answer, or its closed refusal code thrown. */
function unwrap<T>(result: SolanaLendingActionResult): T { if (!result.ok) throw new Error(result.code); return result.value as T; }

export function SolanaLendingProvider({ children }: { children: ReactNode }) {
  const { runtimeWorkflow } = useWorkflow(), solana = useJupiter();
  const [record, setRecord] = useState<SolanaLendingRecord | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const [recovered, setRecovered] = useState(false), [signing, setSigning] = useState(false), [recovering, setRecovering] = useState(true);
  const [attemptedSubmit, setAttemptedSubmit] = useState<string | null>(null), [requiredCeiling, setRequiredCeiling] = useState<SolanaLendingRequiredCeiling | null>(null);
  const [enabled, setEnabled] = useState<Record<SolanaLendingProtocolId, boolean>>({ 'kamino-lend': false, 'jupiter-lend': false });
  const [answered, setAnswered] = useState<Record<SolanaLendingProtocolId, boolean>>({ 'kamino-lend': false, 'jupiter-lend': false });
  const workflow = runtimeWorkflow as unknown as SemanticWorkflow;
  const latest = useRef(workflow); latest.current = workflow;
  const latestSession = useRef(solana.session); latestSession.current = solana.session;
  const busyRef = useRef(false), signingRef = useRef(false), operationEpoch = useRef(0), mounted = useRef(true), followToken = useRef(0);
  // The protocol of the workflow's own (single) Solana lending node; a recovered run without one keeps its own.
  const authoredNode = solanaLendingNodes(workflow)[0] ?? null, authoredProtocol = authoredNode ? lendingProtocolOf(authoredNode) : null;
  const recordProtocol = record ? solanaLendingProtocolOfRun(record.id) : null;
  const protocol: SolanaLendingProtocolId | null = isSolanaLendingProtocol(authoredProtocol) ? authoredProtocol : recordProtocol;
  const retired = Boolean(record && JSON.stringify(record.review.workflow) !== JSON.stringify(workflow) &&
    !(recovered && workflow.revision === 0 && workflow.nodes.every(n => n.actionType.startsWith('mock-'))));
  function accept(value: SolanaLendingRecord) {
    setRecord(value);
    try { window.localStorage.setItem(key, JSON.stringify({ id: value.id })); } catch { /* the server journal remains authoritative */ }
  }
  useEffect(() => {
    mounted.current = true;
    let recovery: Promise<void> = Promise.resolve();
    // A refusal (the flow is off: its DISABLED code) or an unreadable answer leaves the protocol not served; either way its availability is known.
    for (const name of ['kamino-lend', 'jupiter-lend'] as const)
      deploymentCapability(name === 'kamino-lend' ? 'kaminoLendInfo' : 'jupiterLendInfo').then(result => { if (mounted.current && result.ok) setEnabled(current => ({ ...current, [name]: (result.value as { executionEnabled?: unknown }).executionEnabled === true })); })
        .catch(() => undefined).finally(() => { if (mounted.current) setAnswered(current => ({ ...current, [name]: true })); });
    try {
      const pointer = JSON.parse(window.localStorage.getItem(key) ?? 'null') as { id?: unknown } | null;
      const own = pointer && typeof pointer.id === 'string' ? solanaLendingProtocolOfRun(pointer.id) : null;
      // Recovery only reads the durable record (read-only); an unresolved attempt is then observed on the owner's request or by the worker.
      if (own && typeof pointer?.id === 'string')
        recovery = solanaLendingCall(own, 'status', [pointer.id]).then(result => { if (mounted.current && result.ok) { setRecord(result.value as SolanaLendingRecord); setRecovered(true); } })
          .catch(() => undefined);
    } catch { setError('SOLANA_LENDING_RECOVERY_POINTER_INVALID'); }
    void recovery.finally(() => { if (mounted.current) setRecovering(false); });
    return () => { mounted.current = false; };
  }, []);
  // A semantic edit after Review invalidates the authorization, only while nothing can have been sent (no attempt, or a PREPARED one); a submitted,
  // observed or settled run keeps its own state and stays observable.
  useEffect(() => {
    if (!record || !retired || !record.authorization) return;
    if (record.verdict !== 'PENDING' || record.attempt && record.attempt.state !== 'PREPARED') return;
    const own = solanaLendingProtocolOfRun(record.id); if (!own) return;
    solanaLendingCall(own, 'invalidate', [record.id]).then(result => { if (result.ok) setRecord(current => current?.id === record.id ? result.value as SolanaLendingRecord : current); })
      .catch(() => setError('SOLANA_LENDING_AUTHORIZATION_INVALIDATION_FAILED'));
  }, [record, retired]);
  /** `financial`: Simulate, Review and Execute, which never start while the wallet is asked to sign (Observe stays available). */
  async function operation(action: () => Promise<void>, financial = true) {
    if (busyRef.current || recovering || financial && signingRef.current) return;
    const epoch = ++operationEpoch.current; busyRef.current = true; setBusy(true); setError(null); setRequiredCeiling(null);
    try { await action(); } catch (cause) { setError(cause instanceof Error && /^[A-Z][A-Z0-9_]{2,80}$/.test(cause.message) ? cause.message : 'SOLANA_LENDING_OPERATION_FAILED'); }
    finally { if (operationEpoch.current === epoch) { busyRef.current = false; setBusy(false); } }
  }
  // Only the owner's session on Solana mainnet-beta is used; it is the same session every Solana flow shares.
  const session = solana.session?.chain === WALLET_CHAIN ? solana.session : null;
  async function poll(id: string) {
    const own = solanaLendingProtocolOfRun(id); if (!own) throw new Error('SOLANA_LENDING_RUN_MISSING');
    const token = ++followToken.current;
    const outcome = await observeUntilSettled(async () => {
      const observed = unwrap<SolanaLendingRecord>(await solanaLendingCall(own, 'observe', [id]));
      if (mounted.current) accept(observed);
      return observed;
    }, value => !solanaLendingUnresolved(value), { active: () => mounted.current && followToken.current === token, timeoutMs: OBSERVATION_TIMEOUT_MS, transient: observationTransient });
    // The owner's own lending transaction changed its position and the markets: every card read is refreshed (advisory reads only).
    if (outcome.value?.verdict === 'RECONCILED') forgetSolanaLendingMarkets();
  }
  // BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P11): once the page's own follow ended (or after a reload), the durable record the worker keeps settling is re-read until it is final.
  useRunRecordSync<SolanaLendingRecord>({ record, busy: () => busyRef.current || signingRef.current, epoch: () => operationEpoch.current, visible: () => record?.id ?? null,
    read: async shown => { const own = solanaLendingProtocolOfRun(shown.id); return own ? await solanaLendingCall(own, 'status', [shown.id]) as { ok: true; value: SolanaLendingRecord } | { ok: false } : null; },
    accept: value => { accept(value); if (!solanaLendingUnresolved(value)) { setError(null); if (value.verdict === 'RECONCILED') forgetSolanaLendingMarkets(); } } });
  // A new Simulate ends any older run's follow poll, so its observations never overwrite the new run.
  async function simulate() { ++followToken.current; await operation(async () => {
    // HOTFIX-WORKFLOW-CONCURRENCY-001: a pending transaction never blocks a new, separate simulation; the earlier run keeps being observed server-side.
    const snapshot = latest.current, node = solanaLendingNodes(snapshot)[0], own = node ? lendingProtocolOf(node) : null;
    if (!isSolanaLendingProtocol(own)) throw new Error('SOLANA_LENDING_DECLARATION_INVALID');
    if (!session) throw new Error(`${prefixOf(own)}_SOLANA_WALLET_SELECTION_REQUIRED`);
    const owner = session.account.address;
    const result = await solanaLendingCall(own, 'simulate', [snapshot, owner]);
    if (!result.ok && REPAY_CEILING_REFUSALS.has(result.code)) {
      // Repay all refused for its ceiling: name the ceiling the owner's current debt needs (a read-only position read; nothing is prepared).
      const step = node ? solanaLendingDetails(node) : null, positions = step ? await readSolanaLendingPositionsAction(owner).catch(() => null) : null;
      const needed = step && positions?.ok ? solanaLendingRepayCeilingFrom(positions.value as SolanaLendingDiscovery, step, result.code) : null;
      if (mounted.current && latest.current === snapshot) setRequiredCeiling(needed);
    }
    const value = unwrap<SolanaLendingRecord>(result);
    if (latest.current !== snapshot) throw new Error(`${prefixOf(own)}_SEMANTIC_REVISION_CHANGED`);
    accept(value); setRecovered(false);
  }); }
  async function review() { await operation(async () => {
    const own = record ? solanaLendingProtocolOfRun(record.id) : null;
    if (!record || retired || !own) throw new Error(`${prefixOf(own ?? protocol)}_SIMULATION_REQUIRED`);
    accept(unwrap<SolanaLendingRecord>(await solanaLendingCall(own, 'review', [record.id, record.review.commitment, latest.current])));
  }); }
  async function execute() { await operation(async () => {
    const own = record ? solanaLendingProtocolOfRun(record.id) : null, X = prefixOf(own ?? protocol);
    if (!record || !own || retired || record.authorization !== record.review.commitment) throw new Error(`${X}_REVIEW_REQUIRED`);
    if (!enabled[own]) throw new Error(`${X}_MAINNET_EXECUTION_NOT_ENABLED`);
    const current = solana.session, walletChain = solanaLendingProfile(own)?.walletChain ?? WALLET_CHAIN;
    // The wallet session must be the reviewed owner on the reviewed cluster before any durable attempt exists.
    if (!current || current.chain !== walletChain) throw new Error(`${X}_WRONG_CLUSTER`);
    // A different connected account is never substituted for the reviewed owner: its own fresh simulation and Review are required.
    if (current.account.address !== record.review.owner) throw new Error(`${X}_WRONG_OWNER`);
    const snapshot = latest.current;
    const begin = unwrap<SolanaLendingBegin>(await solanaLendingCall(own, 'begin', [record.id, current.account.address, snapshot]));
    accept(begin.record);
    let signed: string;
    signingRef.current = true; setSigning(true); busyRef.current = false; setBusy(false);
    try {
      if (begin.walletChain !== current.chain) throw new Error(`${X}_WRONG_CLUSTER`);
      if (JSON.stringify(latest.current) !== JSON.stringify(snapshot)) throw new Error(`${X}_SEMANTIC_REVISION_CHANGED`);
      // The sole owner-signature request, reachable only from the owner's Authorize / Execute action.
      bindFloFiSigning(current.wallet, signingContextOf(record.id, flowOf(own)));
      signed = await signWithSolanaWallet(current, begin.unsignedTransaction, X, () => {
        if (latestSession.current !== current) throw new Error(`${X}_WALLET_CHANGED`);
        if (JSON.stringify(latest.current) !== JSON.stringify(snapshot)) throw new Error(`${X}_SEMANTIC_REVISION_CHANGED`);
      });
    } catch (cause) {
      // No signed bytes were returned: no transaction can exist. The refusal is recorded (the attempt becomes CANCELLED, nothing was sent). A FloFi
      // Wallet refusal keeps its own code for the owner (its own sentence); the flow records it under this protocol's closed wallet code.
      const floFi = floFiCode(cause);
      const failure = cause instanceof Error && new RegExp(`^${X}_[A-Z0-9_]{2,70}$`).test(cause.message) ? cause.message : walletCode(cause, X);
      const diagnostic: SolanaLendingWalletDiagnostic = { stage: 'SIGN', code: failure, error: bounded(cause) };
      const recorded = await solanaLendingCall(own, 'walletFailure', [record.id, diagnostic]).catch(() => null);
      if (recorded?.ok) accept(recorded.value as SolanaLendingRecord);
      throw new Error(floFi ?? failure, { cause });
    } finally { signingRef.current = false; setSigning(false); }
    // Busy again until the submit answers and the follow starts: no other action may start between the signature and its durable submission.
    busyRef.current = true; setBusy(true);
    let submitted: SolanaLendingRecord;
    try { submitted = unwrap<SolanaLendingRecord>(await solanaLendingCall(own, 'submit', [record.id, signed])); }
    catch (cause) {
      // The submit call failed or its answer was lost: FloFi may already have broadcast. The durable record decides; nothing is ever resent.
      await recoverSubmission(own, record.id);
      throw cause;
    }
    accept(submitted);
    if (submitted.attempt?.signature) await poll(record.id);
  }); }
  /**
   * After a submit whose answer never arrived: the run's durable record is read and adopted, and followed while its attempt may still land
   * (SUBMITTING / SUBMISSION_RESULT_UNKNOWN / PENDING). A record still PREPARED is observed once: the flow serializes that with any submit still in
   * flight, so it either follows the transaction that submit recorded or closes the attempt as never submitted (a late submit is then refused).
   * Until the server answers, the attempt is never shown as merely prepared (`submitAttempted`).
   */
  async function recoverSubmission(own: SolanaLendingProtocolId, id: string) {
    setAttemptedSubmit(id);
    const read = async (method: 'status' | 'observe') => {
      const result = await solanaLendingCall(own, method, [id]).catch(() => null);
      return result?.ok ? result.value as SolanaLendingRecord : null;
    };
    let current = await read('status');
    if (current && mounted.current) accept(current);
    if (!current || current.attempt?.state === 'PREPARED') {
      const observed = await read('observe');
      if (observed) { current = observed; if (mounted.current) accept(observed); }
    }
    if (current && solanaLendingUnresolved(current)) await poll(id).catch(() => undefined);
  }
  async function observe() { await operation(async () => { if (!record) throw new Error('SOLANA_LENDING_RUN_MISSING'); await poll(record.id); }, false); }
  const shownProtocol = protocol ?? recordProtocol;
  return <Context.Provider value={{ record, owner: session?.account.address ?? null, protocol: shownProtocol, network: 'Solana', walletChain: WALLET_CHAIN,
    busy: busy || recovering, error, retired, recovered, executionEnabled: shownProtocol ? enabled[shownProtocol] : false, signing,
    submitAttempted: Boolean(record && attemptedSubmit === record.id && record.verdict === 'PENDING' && record.attempt?.state === 'PREPARED'),
    requiredCeiling: requiredCeiling && requiredCeiling.code === error ? requiredCeiling : null,
    availabilityKnown: name => answered[name] === true, served: name => answered[name] === true && enabled[name] === true,
    connect: async () => { await solana.connect(WALLET_CHAIN); }, simulate, review, execute, observe }}>
    {/* No wrapper element: the provider adds nothing to the page's layout (only the wallet notice while the wallet is asked). */}
    {signing && <WalletPendingNotice/>}{children}</Context.Provider>;
}
export function useSolanaLending() { const value = useContext(Context); if (!value) throw new Error('SOLANA_LENDING_PROVIDER_MISSING'); return value; }
/** The store, or null outside its provider (shared hooks that must also run in harnesses without it). */
export function useOptionalSolanaLending() { return useContext(Context); }
export type SolanaLendingStore = Store;
