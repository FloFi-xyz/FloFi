// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { WalletPendingNotice } from '../components/wallet-pending-notice';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { orcaLiquidityFeeAuthorization, type SolanaWalletChange } from '@defi-workflow-engine/reference-compiler';
import { useWorkflow, type StagedPosition } from './workflow-store';
import { activeNetworkScope } from '../domain/network-scope';
import { useJupiter } from './jupiter-store';
import { solanaLiquidityDetails } from '../domain/solana-liquidity-authoring';
import { isSolanaPositionProtocol, orcaPositionRequestOfMarker, workflowPositionManagement } from '../domain/liquidity-positions';
import { createPositionMintSigner, signOrcaLiquidityTransaction, type PositionMintSigner } from '../wallet/position-mint-signer';
import { solanaLiquidityBegin, solanaLiquidityInvalidate, solanaLiquidityObserve, solanaLiquidityPositions, solanaLiquidityPrice,
  solanaLiquidityReview, solanaLiquiditySimulate, solanaLiquidityStatus, solanaLiquiditySubmit, solanaLiquidityWalletFailure } from '../app/solana-liquidity-action';
import { solanaMainnetLiquidityBegin, solanaMainnetLiquidityInvalidate, solanaMainnetLiquidityObserve, solanaMainnetLiquidityPositions,
  solanaMainnetLiquidityPrice, solanaMainnetLiquidityReview, solanaMainnetLiquiditySimulate, solanaMainnetLiquidityStatus, solanaMainnetLiquiditySubmit,
  solanaMainnetLiquidityWalletFailure } from '../app/solana-mainnet-liquidity-action';
import { meteoraLiquidityBegin, meteoraLiquidityInfo, meteoraLiquidityInvalidate, meteoraLiquidityObserve, meteoraLiquidityPositions, meteoraLiquidityPrice, meteoraLiquidityReview,
  meteoraLiquiditySimulate, meteoraLiquidityStatus, meteoraLiquiditySubmit, meteoraLiquidityWalletFailure } from '../app/meteora-liquidity-action';
import { JUPITER_SOLANA_MAINNET } from '@defi-workflow-engine/action-registry';
import type { SolanaWalletChain } from '../wallet/solana-wallet';
import { bindFloFiSigning } from '../wallet/flofi-wallet-channel';
import { explicitSigningContext, floFiWalletMessage } from '../wallet/flofi-signing';
import type { OrcaPositionEntry, SolanaLiquidityRecord } from '../server/orca-liquidity-service';
import { deploymentCapability } from './capability-snapshot';
import { HELD_FOLLOW_MS, OBSERVATION_TIMEOUT_MS, observationTransient, observeUntilSettled } from '../domain/observation-schedule';
import { useRunRecordSync } from './settlement-sync';

/**
 * BUILD-015 Orca liquidity on Solana Devnet; BUILD-SOLANA-MAINNET-001: the same flow on Solana mainnet-beta (real funds). The authored position's
 * cluster selects the runtime (server actions, storage, wallet chain); the wallet session is shared with the Solana swap (one wallet experience).
 * The OPEN position-mint key lives only in this tab's memory as a non-extractable CryptoKey; it is never persisted, and
 * a reload makes an unsigned OPEN unexecutable (the server then records it as not submitted).
 */
/** BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: COLLECT collects the position's fees only (liquidity unchanged). */
export type LiquidityOperation = 'OPEN' | 'DECREASE_PARTIAL' | 'EXIT' | 'COLLECT';
export type PoolPrice = { price: string; lowerPrice: string; upperPrice: string; tickLower: number; tickUpper: number; tickCurrentIndex: number; slot: number;
  /** BUILD-SOLANA-MAINNET-001: the cluster whose pool this price was read from; a price is only ever used for that cluster. */ network?: 'Solana Devnet' | 'Solana';
  /** The protocol whose pool it was read from; absent for Orca. */ provider?: LiquidityProvider | undefined };
/** BUILD-FLOFI-CLAIM-AND-YIELD-AUTOMATION-001: absent means Orca Whirlpools, as in every authored input. */
type LiquidityProvider = 'Meteora DLMM';
export type SolanaLiquidityNetwork = 'Solana Devnet' | 'Solana';
type Store = { record: SolanaLiquidityRecord | null; positions: OrcaPositionEntry[] | null; busy: boolean; error: string | null; retired: boolean; recovered: boolean;
  executionEnabled: boolean; signing: boolean; owner: string | null; price: PoolPrice | null;
  /** The cluster of the authored position (or of the recovered run); its wallet chain is the only one this flow signs on. */
  network: SolanaLiquidityNetwork; walletChain: SolanaWalletChain; provider: LiquidityProvider | undefined;
  refreshPositions(): Promise<void>; fetchPrice(network?: SolanaLiquidityNetwork, provider?: LiquidityProvider): Promise<PoolPrice | null>; simulate(operation: LiquidityOperation, positionMint?: string, partBps?: number): Promise<void>;
  review(): Promise<void>; execute(): Promise<void>; observe(): Promise<void> };
const Context = createContext<Store | null>(null);
const key = 'gryloo:build015:orca-liquidity';
const runtimes = {
  'Solana Devnet': { walletChain: 'solana:devnet' as SolanaWalletChain, info: () => deploymentCapability('solanaLiquidityInfo'), price: solanaLiquidityPrice, positions: solanaLiquidityPositions,
    simulate: solanaLiquiditySimulate, review: solanaLiquidityReview, invalidate: solanaLiquidityInvalidate, begin: solanaLiquidityBegin,
    walletFailure: solanaLiquidityWalletFailure, submit: solanaLiquiditySubmit, observe: solanaLiquidityObserve, status: solanaLiquidityStatus },
  Solana: { walletChain: 'solana:mainnet' as SolanaWalletChain, info: () => deploymentCapability('solanaMainnetLiquidityInfo'), price: solanaMainnetLiquidityPrice, positions: solanaMainnetLiquidityPositions,
    simulate: solanaMainnetLiquiditySimulate, review: solanaMainnetLiquidityReview, invalidate: solanaMainnetLiquidityInvalidate, begin: solanaMainnetLiquidityBegin,
    walletFailure: solanaMainnetLiquidityWalletFailure, submit: solanaMainnetLiquiditySubmit, observe: solanaMainnetLiquidityObserve, status: solanaMainnetLiquidityStatus },
  /** Meteora DLMM on the same cluster: its own server actions, storage and switches. */
  Meteora: { walletChain: 'solana:mainnet' as SolanaWalletChain, info: meteoraLiquidityInfo, price: meteoraLiquidityPrice, positions: meteoraLiquidityPositions,
    simulate: meteoraLiquiditySimulate, review: meteoraLiquidityReview, invalidate: meteoraLiquidityInvalidate, begin: meteoraLiquidityBegin,
    walletFailure: meteoraLiquidityWalletFailure, submit: meteoraLiquiditySubmit, observe: meteoraLiquidityObserve, status: meteoraLiquidityStatus },
} as const;
type RuntimeKey = keyof typeof runtimes;
const runtimeKey = (network: SolanaLiquidityNetwork, provider: LiquidityProvider | undefined): RuntimeKey => provider ? 'Meteora' : network;
const providerOfRecord = (record: { review: { format: string } }): LiquidityProvider | undefined => record.review.format === 'flofi.meteora-liquidity-review.v1' ? 'Meteora DLMM' : undefined;
/** The runtime that holds a run: its own cluster and protocol, whatever the page shows now. */
const runtimeOfRecord = (record: SolanaLiquidityRecord): RuntimeKey => runtimeKey(networkOfRecord(record), providerOfRecord(record));
const networkOfRecord = (record: SolanaLiquidityRecord): SolanaLiquidityNetwork => record.review.chain === JUPITER_SOLANA_MAINNET.chain ? 'Solana' : 'Solana Devnet';
/**
 * BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: the cluster the store serves. The authored position's own cluster first, then a staged Orca mainnet choice
 * (an existing position on Solana mainnet), then the held run's cluster; with none of them the product (Mainnet-only) and a mainnet wallet
 * session select Solana mainnet, so a mainnet owner is never read as "no wallet" on Devnet. Only the engineering scope defaults to Devnet.
 */
export function solanaLiquidityNetworkOf(input: { authored: SolanaLiquidityNetwork | null; stagedMainnet: boolean; record: SolanaLiquidityNetwork | null;
  sessionChain: SolanaWalletChain | null; publicMainnet: boolean }): SolanaLiquidityNetwork {
  return input.authored ?? (input.stagedMainnet ? 'Solana' : null) ?? input.record
    ?? (input.publicMainnet || input.sessionChain === 'solana:mainnet' ? 'Solana' : 'Solana Devnet');
}
/** A staged mainnet choice (operation, position, share) that a run does not carry: that run's Review is not this choice's. */
export function orcaRunMatchesChoice(record: Pick<SolanaLiquidityRecord, 'positionMint'> & { review: { operation: string; partBps: number | null } },
  staged: { positionId: string; operation: string; partBps: number | null }): boolean {
  return record.positionMint === staged.positionId && record.review.operation === staged.operation && (record.review.partBps ?? null) === staged.partBps;
}
/** The staged operation an Orca runtime serves (the Devnet engineering command, or an Orca mainnet choice); never a Uniswap choice. */
const orcaStaged = (staged: StagedPosition | null | undefined) => staged && (!staged.choice || isSolanaPositionProtocol(staged.choice.position.protocol)) ? staged : null;
const unresolved = (r: SolanaLiquidityRecord | null) => Boolean(r?.attempt && r.verdict === 'PENDING' && ['SUBMITTING', 'SUBMISSION_RESULT_UNKNOWN', 'PENDING'].includes(r.attempt.state));
/** FloFi Wallet's own refusal code (`FLOFI_WALLET_*` with an owner-facing sentence), kept as it is for the panel, or null. */
const floFiCode = (cause: unknown): string | null => cause instanceof Error && floFiWalletMessage(cause.message) ? cause.message : null;
function walletCode(cause: unknown): string {
  const value = cause as { code?: unknown; name?: unknown; message?: unknown } | null;
  return value && (value.code === 4001 || /reject|declin|denied|cancel/i.test(String(value.name ?? '') + String(value.message ?? ''))) ? 'ORCA_LIQUIDITY_WALLET_REJECTED' : 'ORCA_LIQUIDITY_WALLET_SIGN_FAILED';
}
const bounded = (cause: unknown) => { try { const v = cause as Record<string, unknown>; return { name: String(v?.name ?? ''), code: typeof v?.code === 'number' ? v.code : null, message: String(v?.message ?? cause).slice(0, 500) }; } catch { return { message: 'unreadable' }; } };
/** The wallet-change summary a refusal may carry (ORCA_LIQUIDITY_TRANSACTION_CHANGED from the position signer). */
const walletChange = (cause: unknown) => { const change = (cause as { change?: { format?: unknown } } | null)?.change; return change?.format === 'flofi.solana-wallet-change.v1' ? { change: change as SolanaWalletChange } : {}; };

export function SolanaLiquidityProvider({ children }: { children: ReactNode }) {
  const { runtimeWorkflow, sequenceRestore, stagedPosition } = useWorkflow();
  const jupiter = useJupiter();
  // Only an Orca mainnet choice (MANAGE_LIQUIDITY_POSITION) binds a run; the Devnet engineering command keeps preselecting its panel only.
  const staged = orcaStaged(stagedPosition), stagedChoice = staged?.choice ? staged : null;
  const [record, setRecord] = useState<SolanaLiquidityRecord | null>(null), [positions, setPositions] = useState<OrcaPositionEntry[] | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null), [recovered, setRecovered] = useState(false);
  // Manual status checks can overlap the post-signature follow. A failed read belongs only to that unresolved run.
  const [readFailure, setReadFailure] = useState<{ id: string; code: string } | null>(null);
  const [enabled, setEnabled] = useState<Record<RuntimeKey, boolean>>({ 'Solana Devnet': false, Solana: false, Meteora: false });
  const [signing, setSigning] = useState(false), [price, setPrice] = useState<PoolPrice | null>(null);
  const mintSigner = useRef<PositionMintSigner | null>(null), busyRef = useRef(false), operationEpoch = useRef(0), following = useRef(0);
  /** The run shown (a follow applies only to its own run) and whether the provider is mounted. */
  const shownRun = useRef<string | null>(null), mountedRef = useRef(true);
  /** A newer simulation is on its way: what the wallet signs meanwhile for the run it replaces is not submitted. */
  const replacing = useRef(false);
  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);
  const latestSession = useRef(jupiter.session); latestSession.current = jupiter.session;
  // Post-#254 hotfix (the Uniswap pool's PR #254 fix, applied to Orca): an Orca pool step of a step-by-step sequence (Swap → Bridge → Orca Pool,
  // Bridge to Solana → Orca Pool) is simulated, reviewed and executed ALONE, like every other sequence runtime (`SEQUENCE_RUNTIMES`): the store's
  // `runtimeWorkflow` is that step (its amount bound to what the earlier step delivered) and, outside a sequence, the canonical workflow itself.
  // It used the whole workflow, which the Orca compiler refuses with any other step in it (SOLANA_LIQUIDITY_ISOLATED_ONLY).
  const workflow = runtimeWorkflow as unknown as SemanticWorkflow;
  const latest = useRef(workflow); latest.current = workflow;
  const authoredNetwork = workflow.nodes.map(node => solanaLiquidityDetails(node)?.network).find(Boolean) ?? null;
  const authored = authoredNetwork !== null;
  const authoredProvider = workflow.nodes.map(node => solanaLiquidityDetails(node)?.provider).find(Boolean) ?? null;
  // BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001 (F1): with no staged choice, the canonical node's management marker binds the operation and position.
  const marked = workflowPositionManagement(workflow), markerRequest = !stagedChoice && marked && isSolanaPositionProtocol(marked.protocol) ? orcaPositionRequestOfMarker(marked.management) : null;
  const bound = stagedChoice ? { positionId: stagedChoice.positionId, operation: stagedChoice.operation, partBps: stagedChoice.partBps }
    : markerRequest ? { positionId: markerRequest.positionMint, operation: markerRequest.operation, partBps: markerRequest.partBps } : null;
  const network: SolanaLiquidityNetwork = solanaLiquidityNetworkOf({ authored: authoredNetwork, stagedMainnet: Boolean(stagedChoice || markerRequest), record: record ? networkOfRecord(record) : null,
    sessionChain: jupiter.session?.chain ?? null, publicMainnet: activeNetworkScope() === 'PUBLIC_MAINNET' });
  // The authored position's own protocol first, then a staged choice's, then the held run's.
  const provider: LiquidityProvider | undefined = network !== 'Solana' ? undefined : authoredProvider ? authoredProvider === 'Meteora DLMM' ? 'Meteora DLMM' : undefined
    : stagedChoice ? stagedChoice.choice!.position.protocol === 'METEORA' ? 'Meteora DLMM' : undefined : record ? providerOfRecord(record) : undefined;
  const served = runtimeKey(network, provider), runtime = runtimes[served];
  // Only a session on this position's cluster is its owner; a session on the other cluster signs nothing here.
  const session = jupiter.session && jupiter.session.chain === runtime.walletChain ? jupiter.session : null;
  const owner = session?.account.address ?? null, latestOwner = useRef(owner); latestOwner.current = owner;
  const pristineRecovery = recovered && workflow.revision === 0;
  const retired = Boolean(record && (JSON.stringify(record.review.workflow) !== JSON.stringify(workflow) && !pristineRecovery
    || bound && !orcaRunMatchesChoice(record, bound)));
  function accept(value: SolanaLiquidityRecord) { if (shownRun.current !== value.id) setError(null); shownRun.current = value.id; setRecord(value); try { window.localStorage.setItem(key, JSON.stringify({ id: value.id, network: networkOfRecord(value), ...providerOfRecord(value) ? { provider: providerOfRecord(value) } : {} })); } catch { /* the server journal is authoritative */ } }
  useEffect(() => {
    let mounted = true;
    for (const name of Object.keys(runtimes) as RuntimeKey[])
      runtimes[name].info().then(result => { if (mounted && result.ok) setEnabled(current => ({ ...current, [name]: result.value.executionEnabled })); }).catch(() => undefined);
    try {
      const pointer = JSON.parse(window.localStorage.getItem(key) ?? 'null') as { id?: unknown; network?: unknown; provider?: unknown } | null;
      // A pointer written before BUILD-SOLANA-MAINNET-001 has no network: it is a Devnet run.
      const pointed: RuntimeKey = pointer?.network === 'Solana' ? pointer.provider === 'Meteora DLMM' ? 'Meteora' : 'Solana' : 'Solana Devnet';
      if (pointer && typeof pointer.id === 'string' && /^(?:orcalp|dlmmlp)-[a-f0-9]{32}$/.test(pointer.id))
        // BUILD-FLOFI-EXECUTION-CONSISTENCY-001: a run accepted since the page opened is the current one; the saved run stays in the Dashboard.
        runtimes[pointed].status(pointer.id).then(result => { if (mounted && result.ok && !shownRun.current) { shownRun.current = result.value.id; setRecord(result.value); setRecovered(true); } }).catch(() => undefined);
    } catch { setError('ORCA_LIQUIDITY_RECOVERY_POINTER_INVALID'); }
    return () => { mounted = false; };
  }, []);
  // A semantic edit after Review invalidates the authorization; any existing transaction stays observable.
  // While a sequence's completed steps are being re-proven after a reload the runtime step is not settled yet: nothing is invalidated then.
  // A settled run (a completed step once the sequence moved on) keeps its result as reconciled; only a pending run's authorization is ended.
  useEffect(() => { if (record && retired && record.authorization && !sequenceRestore && record.verdict === 'PENDING') runtimes[runtimeOfRecord(record)].invalidate(record.id).then(result => { if (result.ok) setRecord(current => current === record ? result.value : current); })
    .catch(() => { if (shownRun.current === record.id) setError('ORCA_LIQUIDITY_AUTHORIZATION_INVALIDATION_FAILED'); }); }, [record, retired, sequenceRestore]);
  async function operation(action: () => Promise<void>) {
    if (busyRef.current) return; const epoch = ++operationEpoch.current, run = shownRun.current; busyRef.current = true; setBusy(true); setError(null);
    // The wallet prompt releases the page: an earlier run's late refusal never lands on the operation that took its place.
    try { await action(); } catch (cause) { if (operationEpoch.current === epoch || shownRun.current === run) setError(cause instanceof Error ? cause.message : 'ORCA_LIQUIDITY_OPERATION_FAILED'); }
    finally { if (operationEpoch.current === epoch) { busyRef.current = false; setBusy(false); } }
  }
  const refresh = useCallback(async (address: string) => {
    const result = await runtimes[served].positions(address); if (!result.ok) throw new Error(result.code);
    // Another wallet may have connected while they were read: its positions are read on their own.
    if (latestOwner.current === address) setPositions(result.value);
  }, [served]);
  // The owner's positions are read for an authored position, and for a staged mainnet choice (its position must be found for this wallet).
  useEffect(() => { if (owner && (authored || stagedChoice)) refresh(owner).catch(() => undefined); }, [owner, authored, Boolean(stagedChoice), refresh]);
  async function poll(id: string, api: (typeof runtimes)[RuntimeKey]) {
    // BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P11): the shared schedule. It outlasts a read that did not answer and stops when another run is shown or the page unmounts.
    const shown = () => mountedRef.current && shownRun.current === id, until = Date.now() + HELD_FOLLOW_MS;
    following.current++;
    setReadFailure(null);
    try {
      await observeUntilSettled(async () => {
        const observed = await api.observe(id); if (!observed.ok) throw new Error(observed.code);
        if (shown()) accept(observed.value);
        return observed.value;
      }, value => !unresolved(value), { active: () => shown() && Date.now() < until, timeoutMs: OBSERVATION_TIMEOUT_MS, transient: observationTransient });
    } catch (cause) {
      if (shown()) setReadFailure({ id, code: cause instanceof Error ? cause.message : 'ORCA_LIQUIDITY_OPERATION_FAILED' });
    } finally { following.current--; }
  }
  // Once the page's own follow ended (or after a reload), the durable record the worker keeps settling is re-read until it is final.
  useRunRecordSync<SolanaLiquidityRecord>({ record, busy: () => busyRef.current || following.current > 0, epoch: () => operationEpoch.current, visible: () => shownRun.current,
    read: shown => runtimes[runtimeOfRecord(shown)].status(shown.id), accept: value => { accept(value); if (!unresolved(value)) { setError(null); if (owner) void refresh(owner).catch(() => undefined); } } });
  async function refreshPositions() { await operation(async () => { if (!owner) throw new Error('ORCA_LIQUIDITY_SOLANA_WALLET_SELECTION_REQUIRED'); await refresh(owner); }); }
  /** The current price of a cluster's pool (by default the authored position's): a draft on another cluster asks for its own. */
  async function fetchPrice(of: SolanaLiquidityNetwork = network, by: LiquidityProvider | undefined = of === network ? provider : undefined): Promise<PoolPrice | null> {
    let value: PoolPrice | null = null;
    await operation(async () => { const result = await runtimes[runtimeKey(of, by)].price(); if (!result.ok) throw new Error(result.code); value = { ...result.value, network: of, ...by ? { provider: by } : {} }; setPrice(value); });
    return value;
  }
  async function simulate(op: LiquidityOperation, positionMint?: string, partBps?: number) { await operation(async () => {
    // HOTFIX-WORKFLOW-CONCURRENCY-001: a pending transaction never blocks a new, separate simulation; the earlier run keeps being observed
    // server-side and stays listed in Dashboard.
    if (!owner) throw new Error('ORCA_LIQUIDITY_SOLANA_WALLET_SELECTION_REQUIRED');
    // BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: a staged mainnet choice is simulated as exactly its operation on exactly its position — never as OPEN.
    if (bound && (op !== bound.operation || positionMint !== bound.positionId || (partBps ?? null) !== bound.partBps))
      throw new Error('ORCA_POSITION_CHOICE_CHANGED');
    if (stagedChoice && stagedChoice.choice!.position.owner !== owner) throw new Error('ORCA_LIQUIDITY_WRONG_OWNER');
    const snapshot = latest.current;
    let mint = positionMint;
    if (op === 'OPEN') {
      // A fresh client-side key per OPEN simulation; only its public key leaves the browser.
      mintSigner.current = await createPositionMintSigner();
      mint = mintSigner.current.address;
    }
    if (!mint) throw new Error('ORCA_POSITION_UNKNOWN');
    const request = { operation: op as Parameters<typeof runtime.simulate>[2]['operation'], positionMint: mint, ...partBps === undefined ? {} : { partBps } };
    replacing.current = true;
    let result: Awaited<ReturnType<typeof runtime.simulate>>; try { result = await runtime.simulate(snapshot, owner, request); } finally { replacing.current = false; }
    if (!result.ok) throw new Error(result.code);
    if (latest.current !== snapshot) throw new Error('ORCA_LIQUIDITY_SEMANTIC_REVISION_CHANGED');
    accept(result.value); setRecovered(false);
  }); }
  async function review() { await operation(async () => {
    if (!record || retired) throw new Error('ORCA_LIQUIDITY_SIMULATION_REQUIRED');
    const result = await runtimes[runtimeOfRecord(record)].review(record.id, record.review.commitment, latest.current); if (!result.ok) throw new Error(result.code);
    accept(result.value);
  }); }
  async function execute() { await operation(async () => {
    if (!record || retired || shownRun.current !== record.id || record.authorization !== record.review.commitment) throw new Error('ORCA_LIQUIDITY_REVIEW_REQUIRED');
    if (!session) throw new Error('ORCA_LIQUIDITY_SOLANA_WALLET_SELECTION_REQUIRED');
    if (session.account.address !== record.review.owner) throw new Error('ORCA_LIQUIDITY_WRONG_OWNER');
    const needsKey = record.review.signers.length === 2, positionKey = needsKey ? mintSigner.current : null;
    // Refuse before any durable attempt: an OPEN reviewed in another tab or before a reload cannot be completed here.
    if (needsKey && positionKey?.address !== record.review.accounts.positionMint) throw new Error('ORCA_LIQUIDITY_POSITION_KEY_UNAVAILABLE');
    const snapshot = latest.current, api = runtimes[runtimeOfRecord(record)];
    // The session must be on the reviewed cluster before any durable attempt exists.
    if (session.chain !== api.walletChain) throw new Error('ORCA_LIQUIDITY_WRONG_CLUSTER');
    /** While the wallet is open the page may move to a newer run: what this one answers then stays with the server, never shown in its place. */
    const acceptOwn = (value: SolanaLiquidityRecord) => { if (shownRun.current === record.id) accept(value); };
    const begin = await api.begin(record.id, session.account.address, snapshot); if (!begin.ok) throw new Error(begin.code);
    acceptOwn(begin.value.record);
    let signed: string;
    setSigning(true); busyRef.current = false; setBusy(false);
    try {
      if (begin.value.walletChain !== session.chain) throw new Error('ORCA_LIQUIDITY_WRONG_CLUSTER');
      // The sole owner-signature request, reachable only from the owner's Execute click; the mint key signs only afterwards.
      // P05: FloFi Wallet signs only for the reviewed run it is told about (no effect on any other wallet); a Devnet run has no binding.
      // A Meteora run has none either: FloFi Wallet signs only the flows its owner approved for it, and refuses this one before anything is signed.
      bindFloFiSigning(session.wallet, networkOfRecord(record) === 'Solana' && !providerOfRecord(record) ? explicitSigningContext('orca-liquidity-mainnet', record.id) : null);
      signed = await signOrcaLiquidityTransaction(session, begin.value.unsignedTransaction, record.review.message, begin.value.signers, positionKey, () => {
        // Checked before the wallet is asked and again before anything it signed is submitted, as the Solana swap and transfer do.
        if (latestSession.current !== session) throw new Error('ORCA_LIQUIDITY_WALLET_CHANGED');
        if (replacing.current || shownRun.current !== record.id || JSON.stringify(latest.current) !== JSON.stringify(snapshot)) throw new Error('ORCA_LIQUIDITY_SEMANTIC_REVISION_CHANGED');
      }, orcaLiquidityFeeAuthorization(record.review));
    } catch (cause) {
      const failure = cause instanceof Error && /^ORCA_LIQUIDITY_[A-Z_]+$/.test(cause.message) ? cause.message : walletCode(cause);
      const recorded = await api.walletFailure(record.id, { stage: 'SIGN', code: failure, error: bounded(cause), ...walletChange(cause) });
      if (recorded.ok) acceptOwn(recorded.value);
      // A FloFi Wallet refusal keeps its own code (its own sentence) for the owner; the run records this flow's closed wallet code.
      throw new Error(floFiCode(cause) ?? failure, { cause });
    } finally { setSigning(false); if (positionKey && mintSigner.current === positionKey) mintSigner.current = null; }
    const submitted = await api.submit(record.id, signed); if (!submitted.ok) throw new Error(submitted.code);
    acceptOwn(submitted.value);
    if (submitted.value.attempt?.signature) await poll(record.id, api);
    await refresh(session.account.address).catch(() => undefined);
  }); }
  async function observe() { await operation(async () => {
    if (!record) throw new Error('ORCA_LIQUIDITY_RUN_MISSING');
    await poll(record.id, runtimes[runtimeOfRecord(record)]);
    if (owner) await refresh(owner).catch(() => undefined);
  }); }
  return <Context.Provider value={{ record, positions, busy,
    error: error ?? (readFailure && readFailure.id === record?.id && unresolved(record) ? readFailure.code : null), retired, recovered, executionEnabled: enabled[served], signing, owner, price, network, provider,
    walletChain: runtime.walletChain, refreshPositions, fetchPrice, simulate, review, execute, observe }}>
    {signing && <WalletPendingNotice/>}
    <div data-orca-liquidity-wallet-pending={signing ? 'true' : undefined}>{children}</div></Context.Provider>;
}
export function useSolanaLiquidity() { const value = useContext(Context); if (!value) throw new Error('SOLANA_LIQUIDITY_PROVIDER_MISSING'); return value; }
