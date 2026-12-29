// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { resolveWallet, walletContext } from '../domain/wallet-context';
import { UNIVERSAL_NETWORKS } from '@defi-workflow-engine/workflow-contracts';
import { attachTransferMessage, confirmTransferMessage } from '../app/transfer-message-action';
import { transferMessageFor } from './transfer-message-draft';
import { transferMessageKey } from '../domain/transfer-message';
import { WalletPendingNotice } from '../components/wallet-pending-notice';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { useWorkflow } from './workflow-store';
import { useJupiter } from './jupiter-store';
import { solanaSessionCanSign, signWithSolanaWallet, type SolanaWalletChain } from '../wallet/solana-wallet';
import { solanaTransferBegin, solanaTransferInvalidate, solanaTransferObserve, solanaTransferReview, solanaTransferSimulate, solanaTransferStatus,
  solanaTransferSubmit, solanaTransferWalletFailure, type SolanaTransferCluster } from '../app/solana-transfer-action';
import { solanaTransferDetails } from '../domain/solana-transfer-authoring';
import type { SolanaNetwork } from '../domain/jupiter-authoring';
import { lostSubmission, submissionUnanswered } from '../domain/settlement-sync';
import type { SolanaTransferRecord } from '../server/solana-transfer-service';
import { bindFloFiSigning } from '../wallet/flofi-wallet-channel';
import { floFiWalletCodeOf, signingContextOf } from '../wallet/flofi-signing';
import { deploymentCapability } from './capability-snapshot';
import { HELD_FOLLOW_MS, OBSERVATION_TIMEOUT_MS, observationTransient, observeUntilSettled } from '../domain/observation-schedule';
import { useRunRecordSync } from './settlement-sync';

/**
 * BUILD-SOLANA-TRANSFER-UX-001: the Solana transfer runtime in the browser. It signs with the product's one Solana wallet session (the shared
 * session of the Solana flows; nothing connects here on its own) on the transfer's own cluster. Journal, recovery and evidence live on the
 * server; this store holds a pointer to the current run, asks the wallet for exactly one signature after the owner's Authorize, and observes.
 */
const key = 'flofi:solana-transfer';
const X = 'SOLANA_TRANSFER';
const clusterOfNetwork = (network: SolanaNetwork): SolanaTransferCluster => network === 'Solana Devnet' ? 'devnet' : 'mainnet';
const clusterOfId = (id: string): SolanaTransferCluster | null => /^soltx-[a-f0-9]{32}$/.test(id) ? 'mainnet' : /^soltd-[a-f0-9]{32}$/.test(id) ? 'devnet' : null;
const networkOfCluster = (cluster: SolanaTransferCluster): SolanaNetwork => cluster === 'devnet' ? 'Solana Devnet' : 'Solana';
const walletChainOf = (network: SolanaNetwork): SolanaWalletChain => network === 'Solana Devnet' ? 'solana:devnet' : 'solana:mainnet';
type Store = { record: SolanaTransferRecord | null; owner: string | null; network: SolanaNetwork; walletChain: SolanaWalletChain;
  busy: boolean; error: string | null; retired: boolean; recovered: boolean; executionEnabled: boolean; signing: boolean;
  connect(): Promise<void>; simulate(): Promise<void>; review(): Promise<void>; execute(): Promise<void>; observe(): Promise<void> };
const Context = createContext<Store | null>(null);
const unresolved = (record: SolanaTransferRecord | null) => Boolean(record?.attempt && record.verdict === 'PENDING' && ['SUBMITTING', 'SUBMISSION_RESULT_UNKNOWN', 'PENDING'].includes(record.attempt.state));
function walletCode(cause: unknown): string {
  const value = cause as { code?: unknown; name?: unknown; message?: unknown } | null;
  return value && (value.code === 4001 || /reject|declin|denied|cancel/i.test(String(value.name ?? '') + String(value.message ?? ''))) ? `${X}_WALLET_REJECTED` : `${X}_WALLET_SIGN_FAILED`;
}
const bounded = (cause: unknown) => { try { const v = cause as Record<string, unknown>; return { name: String(v?.name ?? ''), code: typeof v?.code === 'number' ? v.code : null, message: String(v?.message ?? cause).slice(0, 500) }; } catch { return { message: 'unreadable' }; } };

export function SolanaTransferProvider({ children }: { children: ReactNode }) {
  const { runtimeWorkflow } = useWorkflow(), solana = useJupiter();
  const [record, setRecord] = useState<SolanaTransferRecord | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const [recovered, setRecovered] = useState(false), [signing, setSigning] = useState(false);
  const [recovering, setRecovering] = useState(true);
  const [enabled, setEnabled] = useState<Record<SolanaTransferCluster, boolean>>({ mainnet: false, devnet: false });
  const workflow = runtimeWorkflow as unknown as SemanticWorkflow;
  const latest = useRef(workflow); latest.current = workflow;
  const latestSession = useRef(solana.session); latestSession.current = solana.session;
  const busyRef = useRef(false), operationEpoch = useRef(0), following = useRef(0);
  /** The run shown (a follow applies only to its own run) and whether the provider is mounted. */
  const shownRun = useRef<string | null>(null), mountedRef = useRef(true);
  /** A newer simulation is on its way: what the wallet signs meanwhile for the run it replaces is not submitted. */
  const replacing = useRef(false);
  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);
  const authored = workflow.nodes.map(node => solanaTransferDetails(node)).find(Boolean) ?? null;
  const recordCluster = record ? clusterOfId(record.id) : null;
  const network: SolanaNetwork = authored?.network ?? (recordCluster ? networkOfCluster(recordCluster) : 'Solana');
  const cluster = clusterOfNetwork(network), walletChain = walletChainOf(network);
  const retired = Boolean(record && JSON.stringify(record.review.workflow) !== JSON.stringify(workflow) && !(recovered && workflow.revision === 0 && workflow.nodes.every(n => n.actionType.startsWith('mock-'))));
  function accept(value: SolanaTransferRecord) { if (shownRun.current !== value.id) setError(null); shownRun.current = value.id; setRecord(value); try { window.localStorage.setItem(key, JSON.stringify({ id: value.id })); } catch { /* the server journal remains authoritative */ } }
  useEffect(() => {
    let mounted = true;
    let recovery: Promise<void> = Promise.resolve();
    for (const name of ['mainnet', 'devnet'] as const)
      deploymentCapability(name === 'mainnet' ? 'solanaTransferMainnet' : 'solanaTransferDevnet').then(result => { if (mounted && result.ok) setEnabled(current => ({ ...current, [name]: result.value.executionEnabled })); }).catch(() => undefined);
    try {
      const pointer = JSON.parse(window.localStorage.getItem(key) ?? 'null') as { id?: unknown } | null;
      const recoveredCluster = pointer && typeof pointer.id === 'string' ? clusterOfId(pointer.id) : null;
      if (recoveredCluster && typeof pointer?.id === 'string')
        recovery = solanaTransferStatus(recoveredCluster, pointer.id).then(result => { if (mounted && result.ok) { shownRun.current = result.value.id; setRecord(result.value); setRecovered(true); } }).catch(() => undefined);
    } catch { setError(`${X}_RECOVERY_POINTER_INVALID`); }
    void recovery.finally(() => { if (mounted) setRecovering(false); });
    return () => { mounted = false; };
  }, []);
  // A semantic edit after Review invalidates the authorization; an existing transaction stays observable.
  useEffect(() => {
    if (!record || !retired || !record.authorization) return;
    const own = clusterOfId(record.id); if (!own) return;
    solanaTransferInvalidate(own, record.id).then(result => { if (result.ok) setRecord(current => current?.id === record.id ? result.value : current); }).catch(() => { if (shownRun.current === record.id) setError(`${X}_AUTHORIZATION_INVALIDATION_FAILED`); });
  }, [record, retired]);
  async function operation(action: () => Promise<void>) {
    if (busyRef.current || recovering) return; const epoch = ++operationEpoch.current, run = shownRun.current; busyRef.current = true; setBusy(true); setError(null);
    // The wallet prompt releases the page: an earlier run's late refusal never lands on the operation that took its place.
    try { await action(); } catch (cause) { if (operationEpoch.current === epoch || shownRun.current === run) setError(cause instanceof Error && /^[A-Z][A-Z0-9_]{2,80}$/.test(cause.message) ? cause.message : `${X}_OPERATION_FAILED`); }
    finally { if (operationEpoch.current === epoch) { busyRef.current = false; setBusy(false); } }
  }
  // Only the owner's session on this cluster is used; it is the same session every Solana flow shares.
  const session = solana.session?.chain === walletChain ? solana.session : null;
  async function poll(id: string) {
    const own = clusterOfId(id) ?? cluster;
    // BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P11): the shared schedule. It outlasts a read that did not answer and stops when another run is shown or the page unmounts.
    const shown = () => mountedRef.current && shownRun.current === id, until = Date.now() + HELD_FOLLOW_MS;
    following.current++;
    try {
      await observeUntilSettled(async () => {
        const observed = await solanaTransferObserve(own, id); if (!observed.ok) throw new Error(observed.code);
        if (shown()) accept(observed.value);
        return observed.value;
      }, value => !unresolved(value), { active: () => shown() && Date.now() < until, timeoutMs: OBSERVATION_TIMEOUT_MS, transient: observationTransient });
    } finally { following.current--; }
  }
  // Once the page's own follow ended (or after a reload), the durable record the worker keeps settling is re-read until it is final.
  useRunRecordSync<SolanaTransferRecord>({ record, busy: () => busyRef.current || following.current > 0, epoch: () => operationEpoch.current, visible: () => shownRun.current,
    read: shown => solanaTransferStatus(clusterOfId(shown.id) ?? cluster, shown.id), accept: value => { accept(value); if (!unresolved(value)) setError(null); } });
  async function simulate() { await operation(async () => {
    // HOTFIX-WORKFLOW-CONCURRENCY-001: a pending transaction never blocks a new, separate simulation; the earlier run keeps being observed
    // server-side and stays listed in Dashboard.
    if (!session) throw new Error(`${X}_SOLANA_WALLET_SELECTION_REQUIRED`);
    const snapshot = latest.current;
    replacing.current = true;
    let result: Awaited<ReturnType<typeof solanaTransferSimulate>>; try { result = await solanaTransferSimulate(cluster, snapshot, session.account.address); } finally { replacing.current = false; }
    if (!result.ok) throw new Error(result.code);
    if (latest.current !== snapshot) throw new Error(`${X}_SEMANTIC_REVISION_CHANGED`);
    accept(result.value); setRecovered(false);
  }); }
  async function review() { await operation(async () => {
    if (!record || retired) throw new Error(`${X}_SIMULATION_REQUIRED`);
    const own = clusterOfId(record.id) ?? cluster;
    const result = await solanaTransferReview(own, record.id, record.review.commitment, latest.current); if (!result.ok) throw new Error(result.code);
    accept(result.value);
  }); }
  async function execute() { await operation(async () => {
    if (!record || retired || shownRun.current !== record.id || record.authorization !== record.review.commitment) throw new Error(`${X}_REVIEW_REQUIRED`);
    const own = clusterOfId(record.id) ?? cluster, current = solana.session;
    if (!current || current.chain !== walletChainOf(networkOfCluster(own))) throw new Error(`${X}_WRONG_CLUSTER`);
    // A different connected account is never substituted for the reviewed owner: its own fresh simulation and Review are required.
    if (current.account.address !== record.review.owner) throw new Error(`${X}_WRONG_OWNER`);
    const { review } = record;
    function assertSigner() {
      if (!current || latestSession.current !== current) throw new Error(`${X}_WALLET_CHANGED`);
      if (own !== 'mainnet') return;
      const { account, wallet } = current;
      const canSign = current.chain === 'solana:mainnet' && solanaSessionCanSign(current);
      const context = walletContext([{ namespace: 'solana', address: account.address, provider: wallet.name,
        origin: 'CONNECTED', session: { chain: UNIVERSAL_NETWORKS.solana.chain, canSign } }]);
      const signer = resolveWallet(context, { chain: review.chain, use: 'SIGN', enabled: enabled[own], bound: review.owner });
      if (signer.kind !== 'RESOLVED') throw new Error(`${X}_WALLET_CHANGED`);
    }
    assertSigner();
    const snapshot = latest.current;
    // V2-UX-TRANSFERS-002: the step's private message is kept with this run before anything is prepared or signed; a refusal stops the transfer
    // here with nothing sent. A transfer without a message never reaches this.
    const transferNode = snapshot.nodes.find(n => n.actionType === 'asset.transfer');
    const message = transferNode ? transferMessageFor(transferMessageKey(snapshot.workflowId, transferNode.nodeId)) : null;
    if (message) {
      const kept = await attachTransferMessage({ runId: record.id, sender: current.account.address, recipient: record.review.recipient, chain: record.review.chain, text: message });
      if (!kept.ok) throw new Error(kept.code);
    }
    /** While the wallet is open the page may move to a newer run: what this one answers then stays with the server, never shown in its place. */
    const acceptOwn = (value: SolanaTransferRecord) => { if (shownRun.current === record.id) accept(value); };
    const begin = await solanaTransferBegin(own, record.id, current.account.address, snapshot); if (!begin.ok) throw new Error(begin.code);
    acceptOwn(begin.value.record);
    let signed: string;
    setSigning(true); busyRef.current = false; setBusy(false);
    try {
      if (begin.value.walletChain !== current.chain) throw new Error(`${X}_WRONG_CLUSTER`);
      if (shownRun.current !== record.id || JSON.stringify(latest.current) !== JSON.stringify(snapshot)) throw new Error(`${X}_SEMANTIC_REVISION_CHANGED`);
      // The sole owner-signature request, reachable only from the owner's Authorize action.
      // BUILD-FLOFI-AUTH-WALLETS-001: FloFi Wallet signs only for the reviewed run it is told about (no effect on any other wallet).
      bindFloFiSigning(current.wallet, signingContextOf(record.id, 'solana-transfer'));
      signed = await signWithSolanaWallet(current, begin.value.unsignedTransaction, X, () => {
        assertSigner();
        if (replacing.current || shownRun.current !== record.id || JSON.stringify(latest.current) !== JSON.stringify(snapshot)) throw new Error(`${X}_SEMANTIC_REVISION_CHANGED`);
      });
    } catch (cause) {
      const failure = cause instanceof Error && new RegExp(`^${X}_[A-Z_]+$`).test(cause.message) ? cause.message : walletCode(cause);
      const recorded = await solanaTransferWalletFailure(own, record.id, { stage: 'SIGN', code: failure, error: bounded(cause) });
      if (recorded.ok) acceptOwn(recorded.value);
      // BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P10): FloFi Wallet's own reason is shown as it is; the run records this flow's closed wallet code.
      throw new Error(floFiWalletCodeOf(cause) ?? failure, { cause });
    } finally { setSigning(false); }
    let submitted = await solanaTransferSubmit(own, record.id, signed).catch(() => null);
    if (!submitted?.ok) {
      // P02: the transaction may have been sent although no answer came back. Its record says so: it is read and followed, never signed or sent again.
      const refused = submitted && !submissionUnanswered(submitted.code) ? submitted.code : null;
      const held = refused ? await solanaTransferStatus(own, record.id).then(value => value.ok ? value.value : null, () => null)
        : await lostSubmission({ status: () => solanaTransferStatus(own, record.id), observe: () => solanaTransferObserve(own, record.id), state: (value: SolanaTransferRecord) => value.attempt?.state });
      if (held) acceptOwn(held);
      if (refused || !held?.attempt?.signature) throw new Error(refused ?? `${X}_${held?.notSubmitted ? 'WALLET_NOT_SUBMITTED' : 'SUBMISSION_UNKNOWN_OBSERVE_EXISTING'}`);
      submitted = { ok: true, value: held };
    }
    acceptOwn(submitted.value);
    if (submitted.value.attempt?.signature) await poll(record.id);
    // Readable by the recipient once FloFi's own record of this run shows it reconciled (read server-side; idempotent).
    if (message) await confirmTransferMessage({ runId: record.id, sender: current.account.address }).catch(() => undefined);
  }); }
  async function observe() { await operation(async () => { if (!record) throw new Error(`${X}_RUN_MISSING`); await poll(record.id); }); }
  return <Context.Provider value={{ record, owner: session?.account.address ?? null, network, walletChain, busy: busy || recovering, error, retired, recovered,
    executionEnabled: enabled[cluster], signing, connect: async () => { await solana.connect(walletChain); }, simulate, review, execute, observe }}>
    {signing && <WalletPendingNotice/>}
    <div data-solana-transfer-wallet-pending={signing ? 'true' : undefined}>{children}</div></Context.Provider>;
}
export function useSolanaTransfer() { const value = useContext(Context); if (!value) throw new Error('SOLANA_TRANSFER_PROVIDER_MISSING'); return value; }
