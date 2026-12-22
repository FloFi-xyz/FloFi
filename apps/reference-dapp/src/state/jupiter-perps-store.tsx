// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { WalletPendingNotice } from '../components/wallet-pending-notice';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { JupiterPerpsContext } from './jupiter-perps-context';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { JUPITER_PERPS_MAINNET } from '@defi-workflow-engine/action-registry';
import { useWorkflow } from './workflow-store';
import { useJupiter } from './jupiter-store';
import { signWithSolanaWallet, type SolanaWalletChain } from '../wallet/solana-wallet';
import { jupiterPerpsCall, readJupiterPerpsPositionsAction, type JupiterPerpsActionResult } from '../app/jupiter-perps-action';
import { isJupiterPerpsWorkflow } from '../domain/jupiter-perps-authoring';
import type { JupiterPerpsBegin, JupiterPerpsPositionsRead, JupiterPerpsRecord, JupiterPerpsWalletDiagnostic } from '../server/jupiter-perps-service';
import { bindFloFiSigning } from '../wallet/flofi-wallet-channel';
import { floFiWalletMessage, signingContextOf } from '../wallet/flofi-signing';
import { OBSERVATION_TIMEOUT_MS, observationTransient, observeUntilSettled } from '../domain/observation-schedule';
import { useRunRecordSync } from './settlement-sync';
import { deploymentCapability } from './capability-snapshot';

/**
 * BUILD-FLOFI-JUPITER-PERPS-HACKATHON-001: the Jupiter Perps runtime in the browser (Solana mainnet-beta, real funds). Journal, recovery and
 * evidence live on the server; this store keeps a pointer to the current run and mirrors the Solana lending store:
 *
 *   simulate (read-only: the protocol's own quote, limits and fees) → review (the owner accepts exactly this commitment) → execute: begin (a fresh
 *   transaction is built, verified and simulated again inside the accepted bounds; PREPARED is durable before any wallet request) → ONE Wallet
 *   Standard `solana:signTransaction` → submit (FloFi verifies the owner's signature over the exact bytes and hands them once to Jupiter's execute
 *   endpoint) → observe until settled (read-only; an unknown outcome is observed, never resent).
 *
 * It signs with the product's one Solana session, never connects by itself, never signs automatically, and refuses a wallet that is not the
 * reviewed owner on Solana mainnet. `positions` is a read-only protocol read for the connected wallet.
 */
const P = JUPITER_PERPS_MAINNET, X = P.codePrefix;
const key = 'flofi:jupiter-perps';
const WALLET_CHAIN: SolanaWalletChain = 'solana:mainnet';
const ID = new RegExp(`^${P.idPrefix}-[a-f0-9]{32}$`);
const Context = JupiterPerpsContext;
/** An attempt that may still land: only observed (by its signature), never resent. */
export const jupiterPerpsUnresolved = (record: JupiterPerpsRecord | null) =>
  Boolean(record?.attempt && record.verdict === 'PENDING' && ['SUBMITTING', 'SUBMISSION_RESULT_UNKNOWN', 'PENDING'].includes(record.attempt.state));
function walletCode(cause: unknown): string {
  const value = cause as { code?: unknown; name?: unknown; message?: unknown } | null;
  return value && (value.code === 4001 || /reject|declin|denied|cancel/i.test(String(value.name ?? '') + String(value.message ?? ''))) ? `${X}_WALLET_REJECTED` : `${X}_WALLET_SIGN_FAILED`;
}
/** FloFi Wallet's own refusal code (`FLOFI_WALLET_*` with an owner-facing sentence), kept as it is for the panel, or null. */
const floFiCode = (cause: unknown) => cause instanceof Error && cause.message.startsWith('FLOFI_WALLET_') && floFiWalletMessage(cause.message) ? cause.message : null;
const bounded = (cause: unknown) => { try { const v = cause as Record<string, unknown>; return { name: String(v?.name ?? ''), code: typeof v?.code === 'number' ? v.code : null, message: String(v?.message ?? cause).slice(0, 500) }; } catch { return { message: 'unreadable' }; } };
/** The flow's answer, or its closed refusal code thrown. */
function unwrap<T>(result: JupiterPerpsActionResult): T { if (!result.ok) throw new Error(result.code); return result.value as T; }

export function JupiterPerpsProvider({ children }: { children: ReactNode }) {
  const { runtimeWorkflow } = useWorkflow(), solana = useJupiter();
  const [record, setRecord] = useState<JupiterPerpsRecord | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const [recovered, setRecovered] = useState(false), [signing, setSigning] = useState(false), [recovering, setRecovering] = useState(true);
  const [attemptedSubmit, setAttemptedSubmit] = useState<string | null>(null);
  const [info, setInfo] = useState<{ answered: boolean; available: boolean; executionEnabled: boolean }>({ answered: false, available: false, executionEnabled: false });
  const workflow = runtimeWorkflow as unknown as SemanticWorkflow;
  const latest = useRef(workflow); latest.current = workflow;
  const latestSession = useRef(solana.session); latestSession.current = solana.session;
  const busyRef = useRef(false), signingRef = useRef(false), operationEpoch = useRef(0), mounted = useRef(true), followToken = useRef(0);
  const retired = Boolean(record && JSON.stringify(record.review.workflow) !== JSON.stringify(workflow) &&
    !(recovered && workflow.revision === 0 && workflow.nodes.every(n => n.actionType.startsWith('mock-'))));
  function accept(value: JupiterPerpsRecord) {
    setRecord(value);
    try { window.localStorage.setItem(key, JSON.stringify({ id: value.id })); } catch { /* the server journal remains authoritative */ }
  }
  useEffect(() => {
    mounted.current = true;
    let recovery: Promise<void> = Promise.resolve();
    // A refusal (the flow is off: its disabled code) or an unreadable answer leaves the flow not served; either way its availability is known.
    deploymentCapability('jupiterPerpsInfo').then(result => { if (mounted.current) setInfo({ answered: true, available: result.ok,
      executionEnabled: result.ok && (result.value as { executionEnabled?: unknown }).executionEnabled === true }); })
      .catch(() => { if (mounted.current) setInfo({ answered: true, available: false, executionEnabled: false }); });
    try {
      const pointer = JSON.parse(window.localStorage.getItem(key) ?? 'null') as { id?: unknown } | null;
      // Recovery only reads the durable record (read-only); an unresolved attempt is then observed on the owner's request.
      if (pointer && typeof pointer.id === 'string' && ID.test(pointer.id))
        recovery = jupiterPerpsCall('status', [pointer.id]).then(result => {
          if (!mounted.current || !result.ok) return;
          const value = result.value as JupiterPerpsRecord;
          // A simulation or Review alone cannot resume after reload. Only an attempt has execution state to recover.
          if (!value.attempt) return;
          setRecord(value); setRecovered(true);
          if (value.attempt.state === 'PREPARED' && !value.notSubmitted) setAttemptedSubmit(value.id);
        })
          .catch(() => undefined);
    } catch { setError(`${X}_RECOVERY_POINTER_INVALID`); }
    void recovery.finally(() => { if (mounted.current) setRecovering(false); });
    return () => { mounted.current = false; };
  }, []);
  // A semantic edit after Review invalidates the authorization, only while nothing can have been sent (no attempt, or a PREPARED one); a submitted,
  // observed or settled run keeps its own state and stays observable.
  useEffect(() => {
    if (!record || recovered || !retired || !record.authorization) return;
    if (record.verdict !== 'PENDING' || record.attempt && record.attempt.state !== 'PREPARED') return;
    jupiterPerpsCall('invalidate', [record.id]).then(result => { if (result.ok) setRecord(current => current?.id === record.id ? result.value as JupiterPerpsRecord : current); })
      .catch(() => setError(`${X}_AUTHORIZATION_INVALIDATION_FAILED`));
  }, [record, retired, recovered]);
  /** `financial`: Simulate, Review and Execute, which never start while the wallet is asked to sign (Observe stays available). */
  async function operation(action: () => Promise<void>, financial = true) {
    if (busyRef.current || recovering || financial && signingRef.current) return;
    const epoch = ++operationEpoch.current; busyRef.current = true; setBusy(true); setError(null);
    try { await action(); } catch (cause) { setError(cause instanceof Error && /^[A-Z][A-Z0-9_]{2,80}$/.test(cause.message) ? cause.message : `${X}_OPERATION_FAILED`); }
    finally { if (operationEpoch.current === epoch) { busyRef.current = false; setBusy(false); } }
  }
  // Only the owner's session on Solana mainnet-beta is used; it is the same session every Solana flow shares.
  const session = solana.session?.chain === WALLET_CHAIN ? solana.session : null;
  async function poll(id: string) {
    const token = ++followToken.current;
    await observeUntilSettled(async () => {
      const observed = unwrap<JupiterPerpsRecord>(await jupiterPerpsCall('observe', [id]));
      if (mounted.current) accept(observed);
      return observed;
    }, value => !jupiterPerpsUnresolved(value), { active: () => mounted.current && followToken.current === token, timeoutMs: OBSERVATION_TIMEOUT_MS, transient: observationTransient });
  }
  // BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P11): once the page's own follow ended (or after a reload), the durable record the worker keeps settling is re-read until it is final.
  useRunRecordSync<JupiterPerpsRecord>({ record, busy: () => busyRef.current || signingRef.current, epoch: () => operationEpoch.current, visible: () => record?.id ?? null,
    read: async shown => await jupiterPerpsCall('status', [shown.id]) as { ok: true; value: JupiterPerpsRecord } | { ok: false },
    accept: value => { accept(value); if (!jupiterPerpsUnresolved(value)) setError(null); } });
  // A new Simulate ends any older run's follow poll, so its observations never overwrite the new run.
  async function simulate() { ++followToken.current; await operation(async () => {
    const snapshot = latest.current;
    if (!isJupiterPerpsWorkflow(snapshot)) throw new Error(`${X}_DECLARATION_INVALID`);
    if (!session) throw new Error(`${X}_SOLANA_WALLET_SELECTION_REQUIRED`);
    const value = unwrap<JupiterPerpsRecord>(await jupiterPerpsCall('simulate', [snapshot, session.account.address]));
    if (latest.current !== snapshot) throw new Error(`${X}_SEMANTIC_REVISION_CHANGED`);
    accept(value); setRecovered(false); setAttemptedSubmit(null);
  }); }
  async function review() { await operation(async () => {
    if (!record || retired || recovered) throw new Error(`${X}_SIMULATION_REQUIRED`);
    accept(unwrap<JupiterPerpsRecord>(await jupiterPerpsCall('review', [record.id, record.review.commitment, latest.current])));
  }); }
  async function execute() { await operation(async () => {
    if (!record || retired || recovered || record.authorization !== record.review.commitment) throw new Error(`${X}_REVIEW_REQUIRED`);
    if (!info.executionEnabled) throw new Error(`${X}_MAINNET_EXECUTION_NOT_ENABLED`);
    const current = solana.session;
    // The wallet session must be the reviewed owner on Solana mainnet before any durable attempt exists.
    if (!current || current.chain !== WALLET_CHAIN) throw new Error(`${X}_WRONG_CLUSTER`);
    // A different connected account is never substituted for the reviewed owner: its own fresh simulation and Review are required.
    if (current.account.address !== record.review.owner) throw new Error(`${X}_WRONG_OWNER`);
    const snapshot = latest.current;
    // `begin` builds a fresh transaction (the reviewed one's blockhash is long gone), verifies and simulates it again inside the accepted bounds.
    const begin = unwrap<JupiterPerpsBegin>(await jupiterPerpsCall('begin', [record.id, current.account.address, snapshot]));
    accept(begin.record);
    let signed: string;
    signingRef.current = true; setSigning(true); busyRef.current = false; setBusy(false);
    try {
      if (begin.walletChain !== current.chain) throw new Error(`${X}_WRONG_CLUSTER`);
      if (JSON.stringify(latest.current) !== JSON.stringify(snapshot)) throw new Error(`${X}_SEMANTIC_REVISION_CHANGED`);
      // The sole owner-signature request, reachable only from the owner's Authorize / Execute action.
      // BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P02): FloFi Wallet binds it to this run; its server signs only the transaction this run prepared.
      bindFloFiSigning(current.wallet, signingContextOf(record.id, P.flow));
      signed = await signWithSolanaWallet(current, begin.unsignedTransaction, X, () => {
        if (latestSession.current !== current) throw new Error(`${X}_WALLET_CHANGED`);
        if (JSON.stringify(latest.current) !== JSON.stringify(snapshot)) throw new Error(`${X}_SEMANTIC_REVISION_CHANGED`);
      });
      // The transaction lives about half a minute: a signature returned after its window is never sent (the server refuses it too).
      if (Date.now() >= Date.parse(begin.signBy)) throw new Error(`${X}_SIGN_WINDOW_EXPIRED`);
    } catch (cause) {
      // No signed bytes were sent: no transaction can exist. The refusal is recorded (the attempt becomes CANCELLED, nothing was sent). A FloFi
      // Wallet refusal keeps its own code for the owner (its own sentence); the flow records it under this protocol's closed wallet code.
      const floFi = floFiCode(cause);
      const failure = cause instanceof Error && new RegExp(`^${X}_[A-Z0-9_]{2,70}$`).test(cause.message) ? cause.message : walletCode(cause);
      const diagnostic: JupiterPerpsWalletDiagnostic = { stage: 'SIGN', code: failure, error: bounded(cause) };
      const recorded = await jupiterPerpsCall('walletFailure', [record.id, diagnostic]).catch(() => null);
      if (recorded?.ok) accept(recorded.value as JupiterPerpsRecord);
      throw new Error(floFi ?? failure, { cause });
    } finally { signingRef.current = false; setSigning(false); }
    // Busy again until the submit answers and the follow starts: no other action may start between the signature and its durable submission.
    busyRef.current = true; setBusy(true);
    let submitted: JupiterPerpsRecord;
    try { submitted = unwrap<JupiterPerpsRecord>(await jupiterPerpsCall('submit', [record.id, signed])); }
    catch (cause) {
      // The submit call failed or its answer was lost: Jupiter may already hold the transaction. The durable record decides; nothing is ever resent.
      await recoverSubmission(record.id);
      throw cause;
    }
    accept(submitted);
    if (submitted.attempt?.signature && jupiterPerpsUnresolved(submitted)) await poll(record.id);
  }); }
  /**
   * After a submit whose answer never arrived: the run's durable record is read and adopted, and followed while its attempt may still land. A record
   * still PREPARED is observed once: the flow serializes that with any submit still in flight, so it either follows the transaction that submit
   * recorded or closes the attempt as never submitted (a late submit is then refused). Until the server answers, the attempt is never shown as
   * merely prepared (`submitAttempted`).
   */
  async function recoverSubmission(id: string) {
    setAttemptedSubmit(id);
    const read = async (method: 'status' | 'observe') => {
      const result = await jupiterPerpsCall(method, [id]).catch(() => null);
      return result?.ok ? result.value as JupiterPerpsRecord : null;
    };
    let current = await read('status');
    if (current && mounted.current) accept(current);
    if (!current || current.attempt?.state === 'PREPARED') {
      const observed = await read('observe');
      if (observed) { current = observed; if (mounted.current) accept(observed); }
    }
    if (current && jupiterPerpsUnresolved(current)) await poll(id).catch(() => undefined);
  }
  async function observe() { await operation(async () => { if (!record) throw new Error(`${X}_RUN_MISSING`); await poll(record.id); }, false); }
  async function positions(): Promise<JupiterPerpsPositionsRead> {
    const owner = latestSession.current?.chain === WALLET_CHAIN ? latestSession.current.account.address : null;
    if (!owner) throw new Error(`${X}_SOLANA_WALLET_SELECTION_REQUIRED`);
    return unwrap<JupiterPerpsPositionsRead>(await readJupiterPerpsPositionsAction(owner));
  }
  return <Context.Provider value={{ record, owner: session?.account.address ?? null, network: 'Solana', walletChain: WALLET_CHAIN,
    busy: busy || recovering, error, retired, recovered, signing, availabilityKnown: info.answered, available: info.available, executionEnabled: info.executionEnabled,
    submitAttempted: Boolean(record && attemptedSubmit === record.id && record.verdict === 'PENDING' && record.attempt?.state === 'PREPARED'),
    positions, connect: async () => { await solana.connect(WALLET_CHAIN); }, simulate, review, execute, observe }}>
    {/* No wrapper element: the provider adds nothing to the page's layout (only the wallet notice while the wallet is asked). */}
    {signing && <WalletPendingNotice/>}{children}</Context.Provider>;
}
export { useJupiterPerps, useOptionalJupiterPerps, type JupiterPerpsStore } from './jupiter-perps-context';
