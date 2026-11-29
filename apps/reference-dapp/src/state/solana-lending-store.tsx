// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { WalletPendingNotice } from '../components/wallet-pending-notice';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { solanaLendingProfile } from '@defi-workflow-engine/action-registry';
import { useWorkflow } from './workflow-store';
import { useJupiter } from './jupiter-store';
import { signWithSolanaWallet, type SolanaWalletChain } from '../wallet/solana-wallet';
import { solanaLendingCall, type SolanaLendingActionResult } from '../app/solana-lending-action';
import { lendingProtocolOf, isSolanaLendingProtocol, solanaLendingNodes, type SolanaLendingProtocolId } from '../domain/solana-lending-authoring';
import type { SolanaLendingBegin, SolanaLendingRecord, SolanaLendingWalletDiagnostic } from '../server/solana-lending-service';
import { bindFloFiSigning } from '../wallet/flofi-wallet-channel';
import { signingContextOf } from '../wallet/flofi-signing';
import { observeUntilSettled } from '../domain/observation-schedule';
import { forgetSolanaLendingMarkets } from './solana-lending-reads';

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
type Store = { record: SolanaLendingRecord | null; owner: string | null; protocol: SolanaLendingProtocolId | null; network: 'Solana'; walletChain: SolanaWalletChain;
  busy: boolean; error: string | null; retired: boolean; recovered: boolean; executionEnabled: boolean; signing: boolean;
  connect(): Promise<void>; simulate(): Promise<void>; review(): Promise<void>; execute(): Promise<void>; observe(): Promise<void> };
const Context = createContext<Store | null>(null);
/** An attempt that may still land: only observed (by its signature), never resent. */
export const solanaLendingUnresolved = (record: SolanaLendingRecord | null) =>
  Boolean(record?.attempt && record.verdict === 'PENDING' && ['SUBMITTING', 'SUBMISSION_RESULT_UNKNOWN', 'PENDING'].includes(record.attempt.state));
function walletCode(cause: unknown, prefix: string): string {
  const value = cause as { code?: unknown; name?: unknown; message?: unknown } | null;
  return value && (value.code === 4001 || /reject|declin|denied|cancel/i.test(String(value.name ?? '') + String(value.message ?? ''))) ? `${prefix}_WALLET_REJECTED` : `${prefix}_WALLET_SIGN_FAILED`;
}
const bounded = (cause: unknown) => { try { const v = cause as Record<string, unknown>; return { name: String(v?.name ?? ''), code: typeof v?.code === 'number' ? v.code : null, message: String(v?.message ?? cause).slice(0, 500) }; } catch { return { message: 'unreadable' }; } };
/** The flow's answer, or its closed refusal code thrown. */
function unwrap<T>(result: SolanaLendingActionResult): T { if (!result.ok) throw new Error(result.code); return result.value as T; }

export function SolanaLendingProvider({ children }: { children: ReactNode }) {
  const { runtimeWorkflow } = useWorkflow(), solana = useJupiter();
  const [record, setRecord] = useState<SolanaLendingRecord | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const [recovered, setRecovered] = useState(false), [signing, setSigning] = useState(false), [recovering, setRecovering] = useState(true);
  const [enabled, setEnabled] = useState<Record<SolanaLendingProtocolId, boolean>>({ 'kamino-lend': false, 'jupiter-lend': false });
  const workflow = runtimeWorkflow as unknown as SemanticWorkflow;
  const latest = useRef(workflow); latest.current = workflow;
  const latestSession = useRef(solana.session); latestSession.current = solana.session;
  const busyRef = useRef(false), operationEpoch = useRef(0), mounted = useRef(true), followToken = useRef(0);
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
    for (const name of ['kamino-lend', 'jupiter-lend'] as const)
      solanaLendingCall(name, 'info', []).then(result => { if (mounted.current && result.ok) setEnabled(current => ({ ...current, [name]: (result.value as { executionEnabled?: unknown }).executionEnabled === true })); })
        .catch(() => undefined);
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
  // A semantic edit after Review invalidates the authorization; an existing transaction stays observable.
  useEffect(() => {
    if (!record || !retired || !record.authorization) return;
    const own = solanaLendingProtocolOfRun(record.id); if (!own) return;
    solanaLendingCall(own, 'invalidate', [record.id]).then(result => { if (result.ok) setRecord(current => current?.id === record.id ? result.value as SolanaLendingRecord : current); })
      .catch(() => setError('SOLANA_LENDING_AUTHORIZATION_INVALIDATION_FAILED'));
  }, [record, retired]);
  async function operation(action: () => Promise<void>) {
    if (busyRef.current || recovering) return; const epoch = ++operationEpoch.current; busyRef.current = true; setBusy(true); setError(null);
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
    }, value => !solanaLendingUnresolved(value), { active: () => mounted.current && followToken.current === token });
    // The owner's own lending transaction changed its position and the markets: every card read is refreshed (advisory reads only).
    if (outcome.value?.verdict === 'RECONCILED') forgetSolanaLendingMarkets();
  }
  async function simulate() { await operation(async () => {
    // HOTFIX-WORKFLOW-CONCURRENCY-001: a pending transaction never blocks a new, separate simulation; the earlier run keeps being observed server-side.
    const snapshot = latest.current, node = solanaLendingNodes(snapshot)[0], own = node ? lendingProtocolOf(node) : null;
    if (!isSolanaLendingProtocol(own)) throw new Error('SOLANA_LENDING_DECLARATION_INVALID');
    if (!session) throw new Error(`${prefixOf(own)}_SOLANA_WALLET_SELECTION_REQUIRED`);
    const owner = session.account.address;
    const value = unwrap<SolanaLendingRecord>(await solanaLendingCall(own, 'simulate', [snapshot, owner]));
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
    setSigning(true); busyRef.current = false; setBusy(false);
    try {
      if (begin.walletChain !== current.chain) throw new Error(`${X}_WRONG_CLUSTER`);
      if (JSON.stringify(latest.current) !== JSON.stringify(snapshot)) throw new Error(`${X}_SEMANTIC_REVISION_CHANGED`);
      // The sole owner-signature request, reachable only from the owner's Authorize / Execute action. FloFi Wallet signs only for a run it can
      // bind (Solana lending is not one yet, so it refuses by name); any other wallet is unaffected.
      bindFloFiSigning(current.wallet, signingContextOf(record.id, flowOf(own)));
      signed = await signWithSolanaWallet(current, begin.unsignedTransaction, X, () => {
        if (latestSession.current !== current) throw new Error(`${X}_WALLET_CHANGED`);
        if (JSON.stringify(latest.current) !== JSON.stringify(snapshot)) throw new Error(`${X}_SEMANTIC_REVISION_CHANGED`);
      });
    } catch (cause) {
      // No signed bytes were returned: no transaction can exist. The refusal is recorded (the attempt becomes CANCELLED, nothing was sent).
      const failure = cause instanceof Error && new RegExp(`^${X}_[A-Z0-9_]{2,70}$`).test(cause.message) ? cause.message : walletCode(cause, X);
      const diagnostic: SolanaLendingWalletDiagnostic = { stage: 'SIGN', code: failure, error: bounded(cause) };
      const recorded = await solanaLendingCall(own, 'walletFailure', [record.id, diagnostic]).catch(() => null);
      if (recorded?.ok) accept(recorded.value as SolanaLendingRecord);
      throw new Error(failure, { cause });
    } finally { setSigning(false); }
    const submitted = unwrap<SolanaLendingRecord>(await solanaLendingCall(own, 'submit', [record.id, signed]));
    accept(submitted);
    if (submitted.attempt?.signature) await poll(record.id);
  }); }
  async function observe() { await operation(async () => { if (!record) throw new Error('SOLANA_LENDING_RUN_MISSING'); await poll(record.id); }); }
  const shownProtocol = protocol ?? recordProtocol;
  return <Context.Provider value={{ record, owner: session?.account.address ?? null, protocol: shownProtocol, network: 'Solana', walletChain: WALLET_CHAIN,
    busy: busy || recovering, error, retired, recovered, executionEnabled: shownProtocol ? enabled[shownProtocol] : false, signing,
    connect: async () => { await solana.connect(WALLET_CHAIN); }, simulate, review, execute, observe }}>
    {/* No wrapper element: the provider adds nothing to the page's layout (only the wallet notice while the wallet is asked). */}
    {signing && <WalletPendingNotice/>}{children}</Context.Provider>;
}
export function useSolanaLending() { const value = useContext(Context); if (!value) throw new Error('SOLANA_LENDING_PROVIDER_MISSING'); return value; }
/** The store, or null outside its provider (shared hooks that must also run in harnesses without it). */
export function useOptionalSolanaLending() { return useContext(Context); }
export type SolanaLendingStore = Store;
