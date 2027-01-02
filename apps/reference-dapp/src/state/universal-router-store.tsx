// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { useLocale } from '../i18n/locale';
import { watchWalletResponse, walletResultStorage, rememberWalletReport, forgetWalletReport, readWalletReports, walletReportRecorded } from './wallet-request-lifecycle';
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { UNIVERSAL_NETWORKS, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { useWorkflow } from './workflow-store';
import { injected, useBuild009Wallet, type SimulateOptions } from './build009-wallet-store';
import { useJupiter } from './jupiter-store';
import { signSolanaMessage, signWithSolanaWallet } from '../wallet/solana-wallet';
import { createOneUseSigner, signWithMessageAccount, type PositionMintSigner } from '../wallet/position-mint-signer';
import { assertFloFiReviewTime, bindFloFiSigning } from '../wallet/flofi-wallet-channel';
import { explicitSigningContext, floFiRefusalCode, floFiWalletCodeOf, signingContextOf } from '../wallet/flofi-signing';
import { prepareEvmBridge, universalBegin, universalDiscover, universalHandoff, universalInvalidate, universalObserve, universalRefresh, universalReport, universalReview,
  universalRuns, universalSimulate, universalStatus, universalSubmit, universalWalletFailure, type UniversalEcosystem,
  type UniversalRunSummary } from '../app/universal-router-action';
import { solanaSessionStatus, solanaSignIn, solanaSignInChallenge, walletSessionStatus, walletSignIn, walletSignInChallenge } from '../app/wallet-session-action';
import { universalBridgeOfWorkflow, type UniversalBridgeDetails } from '../domain/universal-bridge-authoring';
import { resolvedAddress, useDestinationWallets } from './destination-wallets';
import { destinationsOn, DESTINATION_ISSUE, destinationIssue, destinationRequirement, type DestinationIssue, type DestinationRequirement } from '../domain/destination-wallet';
import { bridgeReviewChanges, REQUOTE_IN_PLACE, requotableInPlace, type BridgeReviewChange } from '../domain/bridge-review-recovery';
import { isBitcoinQuotePolicyRefusal, isProviderRouteRefusal } from '../domain/bridge-failure';
import { observeWalletNonce, walletNonceRefusal } from '../domain/wallet-nonce';
import { useSettlementSync, useVisiblePoll } from './settlement-sync';
import { lostSubmission, SETTLEMENT_SYNC_MS, submissionUnanswered } from '../domain/settlement-sync';
import { WALLET_PROOF_CHANGED } from '../domain/wallet-proof-events';
import { followDelivery, HELD_FOLLOW_MS, OBSERVATION_TIMEOUT_MS, observationTransient, observeUntilSettled } from '../domain/observation-schedule';
import type { useRouter } from './router-store';
import type { DiscoveryResult } from '../server/universal-router/discovery';
import type { UniversalRecord, UniversalWalletDiagnostic } from '../server/universal-router/types';
import { bridgeEstimateRequest } from '../domain/bridge-estimate';
import { bridgeFeeAuthorization } from '../domain/bridge-fee-authorization';
import { deploymentCapability } from './capability-snapshot';
import { announceProof, knownSession, sharedSolanaSession, sharedWalletSession, whenSessionChanges, sessionBeforeSignIn } from './session-status';

/**
 * BUILD-CROSSCHAIN-UNIVERSAL-001 browser state for the universal Cross-chain Router. The server-held run is authoritative; this store keeps a
 * pointer (run id, ecosystem, owner and the last EVM hash) so a reload resumes observation. The source wallet signs: an EVM wallet (Sign-In With
 * Ethereum session; it sends each reviewed call) or a Solana wallet (Sign-In With Solana session; it signs the reviewed message, which FloFi
 * verifies and broadcasts once). Across ecosystems the destination wallet is the connected wallet of the other ecosystem, or an explicit
 * recipient. The only submission point is the owner's Execute click, after a durable handoff and fresh account/chain checks.
 */
const KEY = 'flofi:crosschain-universal:run';
const REFUSALS = [4001, 4100, 4200];
const OBSERVABLE = ['SUBMITTING', 'SUBMISSION_RESULT_UNKNOWN', 'PENDING'];
type Pointer = { id: string; attemptId?: string; ecosystem: UniversalEcosystem; owner: string; hash?: string };
type Store = { available: boolean; /** BUILD-FLOFI-CHAT-E2E-FIX-002: false until availability answered. */ availabilityKnown: boolean; executionEnabled: boolean; details: UniversalBridgeDetails | null; ecosystem: UniversalEcosystem | null;
  owner: string | null; destinationWallet: string | null; record: UniversalRecord | null; discovery: DiscoveryResult | null; busy: boolean; signing: boolean;
  error: string | null; correlationId: string | null; retired: boolean; destinationRetired?: boolean; recovered: boolean; runs: readonly UniversalRunSummary[]; signedIn: boolean;
  connect(): Promise<void>; signIn(): Promise<void>; discover(): Promise<void>; simulate(adopt?: ReturnType<typeof useRouter>['adoptBridge'], options?: SimulateOptions): Promise<void>; refresh(): Promise<void>; review(): Promise<void>;
  execute(): Promise<void>; observe(): Promise<void>; open(runId: string): Promise<void>; loadRuns(): Promise<void>; switchNetwork(): Promise<void>;
  /** BUILD-FLOFI-MAINNET-EXEC-002: the last automatic in-place re-quote (the refusal code and the material values it changed), or null. */
  requoted: { readonly code: string; readonly runId: string; readonly changes: readonly BridgeReviewChange[] } | null;
  /** Review round 3: the owner's wallets connected in this session or on the FloFi account (not the device's saved Credentials addresses). */
  ownDestinations?: readonly string[]; /** The one Solana wallet a bridge with no recipient written on it delivers to, when there is exactly one. */ solanaWallet?: string | null;
  /**
   * BUILD-FLOFI-UNIFIED-WALLET-RESOLUTION-P0-001: the bridge's recipient as every surface reads it (`destinationRequirement`), and the refusal it
   * stands for while it blocks Simulate (no destination wallet yet, a choice pending, or the account's wallets still loading), or null.
   */
  destination?: DestinationRequirement | null; destinationIssue?: DestinationIssue | null };
const Context = createContext<Store | null>(null);
/** FIX-09: how long a simulation waits for the wallet's sign-in signature (a human reads the message) and for the quote round-trip. */
export const SIGNIN_TIMEOUT_MS = 180_000, SIMULATION_TIMEOUT_MS = 60_000;
/**
 * FIX-09: a defined outcome for every awaited step of a simulation. On timeout the awaiting caller throws `code` (busy clears, the refusal is
 * shown, retry stays available); the underlying promise keeps running but nothing after the timed-out await consumes its late answer, so a
 * stale result can never overwrite a newer workflow state.
 */
export const bounded = <T,>(work: Promise<T>, ms: number, code: string): Promise<T> => new Promise<T>((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error(code)), ms);
  work.then(value => { clearTimeout(timer); resolve(value); }, cause => { clearTimeout(timer); reject(cause); });
});
type SimulationWallets = { readonly owner: string | null; readonly destination: string | null };
export function universalSimulationWalletsCurrent(before: SimulationWallets, current: SimulationWallets, owner: string) {
  return current.destination === before.destination && (!before.owner || before.owner === owner) && (current.owner === owner || !before.owner && !current.owner);
}
const unwrap = <T,>(result: { ok: true; value: T } | { ok: false; code: string; correlationId?: string }): T => { if (!result.ok) throw Object.assign(new Error(result.code), { correlationId: result.correlationId }); return result.value; };
const utf8Hex = (text: string) => '0x' + Array.from(new TextEncoder().encode(text), b => b.toString(16).padStart(2, '0')).join('');
const ecosystemOfRecord = (record: UniversalRecord): UniversalEcosystem => record.review.source.ecosystem;
function errorValue(value: unknown): unknown {
  if (!value || typeof value !== 'object') return typeof value === 'string' ? value.slice(0, 512) : value ?? null;
  const v = value as { code?: unknown; message?: unknown };
  return { code: typeof v.code === 'number' || typeof v.code === 'string' ? v.code : null, message: typeof v.message === 'string' ? v.message.slice(0, 512) : null };
}
function readPointer(): Pointer | null {
  try {
    const value = JSON.parse(window.localStorage.getItem(KEY) ?? 'null') as Pointer | null;
    return value && typeof value.id === 'string' && /^xuni-[a-f0-9]{32}$/.test(value.id) && (value.ecosystem === 'EVM' || value.ecosystem === 'SOLANA') ? value : null;
  } catch { return null; }
}

export function UniversalRouterProvider({ children, automationId, approvalDestination = null, approving = false }: { children: ReactNode; automationId?: string | null;
  /** The step of an approved workflow run: the steps after it are the run's, not this page's. */ readonly approving?: boolean;
  approvalDestination?: { readonly workflowId: string; readonly address: string } | null }) {
  const { t: tr } = useLocale();
  const { runtimeWorkflow, sequence } = useWorkflow(), wallet = useBuild009Wallet(), solana = useJupiter();
  const stepWaits = approving || Boolean(sequence && sequence.cursor < sequence.steps.length - 1);
  const [record, setRecord] = useState<UniversalRecord | null>(null), [discovery, setDiscovery] = useState<DiscoveryResult | null>(null);
  const [busy, setBusy] = useState(false), [signing, setSigning] = useState(false), [error, setError] = useState<string | null>(null);
  const [correlationId, setCorrelationId] = useState<string | null>(null);
  const [requoted, setRequoted] = useState<Store['requoted']>(null);
  const [available, setAvailable] = useState(false), [executionEnabled, setExecutionEnabled] = useState(false), [recovered, setRecovered] = useState(false);
  const [availabilityKnown, setAvailabilityKnown] = useState(false);
  const [runs, setRuns] = useState<readonly UniversalRunSummary[]>([]), [sessions, setSessions] = useState<{ EVM: string | null; SOLANA: string | null }>({ EVM: null, SOLANA: null });
  const workflow = runtimeWorkflow as unknown as SemanticWorkflow;
  const details = universalBridgeOfWorkflow(workflow);
  // BTC-NATIVE-001: a source is never Bitcoin (destination-only), so the signing ecosystem is EVM or Solana.
  const ecosystem: UniversalEcosystem | null = details ? UNIVERSAL_NETWORKS[details.source].ecosystem as UniversalEcosystem : record ? ecosystemOfRecord(record) : null;
  const destinationEcosystem = details ? UNIVERSAL_NETWORKS[details.destination].ecosystem : null;
  const solanaAccount = solana.session?.chain === 'solana:mainnet' ? solana.session.account.address : null;
  const owner = ecosystem === 'EVM' ? wallet.account : ecosystem === 'SOLANA' ? solanaAccount : null;
  // BUILD-FLOFI-MAINNET-EXEC-002: across ecosystems the funds go to the owner's wallet of the destination ecosystem — the one connected in this
  // session, else the one associated with the FloFi account, else the one saved in Credentials (exactly one per tier; several: the owner chooses
  // on the card, which writes it as an explicit recipient). The Review binds and shows this exact address.
  const everyDestination = useDestinationWallets(wallet), destinations = details ? destinationsOn(UNIVERSAL_NETWORKS[details.destination].chain, everyDestination) : everyDestination;
  const connectedDestination = destinationEcosystem === 'EVM' ? destinations.evm : destinations.solana;
  const pinned = approvalDestination && approvalDestination.workflowId === workflow.workflowId && destinationEcosystem && destinationEcosystem !== ecosystem
    ? approvalDestination.address : null;
  // BTC-NATIVE-001: a Bitcoin destination is always the explicit Bitcoin address written on the card; no connected wallet is shown or sent for it.
  const destinationWallet = destinationEcosystem && destinationEcosystem !== ecosystem && destinationEcosystem !== 'BITCOIN' ? pinned ?? resolvedAddress(connectedDestination) : null;
  const implicitDestination = details?.fields.recipient === 'CONNECTED_DESTINATION_WALLET' ? destinationWallet : null;
  // BUILD-FLOFI-UNIFIED-WALLET-RESOLUTION-P0-001 (incident: an EVM → Solana bridge with MetaMask connected and no Solana wallet known): a NEW
  // simulation of a bridge whose destination wallet is not resolved is refused HERE, before any sign-in signature, with what is actually missing — the receiving
  // wallet, never the signing one. Within one ecosystem the recipient is the signing wallet itself (`OWNER`) and nothing more is asked.
  const destination = details ? destinationRequirement(implicitDestination && pinned ? pinned : details.fields.recipient,
    destinationEcosystem && destinationEcosystem !== ecosystem ? connectedDestination : { kind: 'NONE' }) : null;
  const destinationBlock = destination ? destinationIssue(destination) : null;
  const latestDestinationBlock = useRef(destinationBlock); latestDestinationBlock.current = destinationBlock;
  // Workflow review: once the destination resolves, an earlier destination refusal is no longer the bridge's state.
  useEffect(() => { if (!destinationBlock) setError(current => current && /^UNIVERSAL_DESTINATION_WALLETS?_/.test(current) ? null : current); }, [destinationBlock]);
  const latestSimulationWallets = useRef<SimulationWallets>({ owner, destination: implicitDestination });
  latestSimulationWallets.current = { owner, destination: implicitDestination };
  // Review round 3: only these may be called "your wallet" in the chat Review; a saved Credentials address is the device's, not proof of control.
  const ownDestinations = useMemo(() => [...destinations.inventory.session, ...destinations.inventory.account].map(entry => entry.address), [destinations.inventory]);
  const latest = useRef(workflow); latest.current = workflow;
  const discoveryScope = JSON.stringify([workflow, owner, destinationWallet]);
  const latestDiscoveryScope = useRef(discoveryScope); latestDiscoveryScope.current = discoveryScope;
  useEffect(() => { setDiscovery(null); }, [workflow, owner, destinationWallet]);
  const latestSolana = useRef(solana.session); latestSolana.current = solana.session;
  const busyRef = useRef(false), operationEpoch = useRef(0), following = useRef(0), mountedRef = useRef(true);
  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);
  const visibleRun = useRef(record?.id); visibleRun.current = record?.id;
  // KAN-164: the one-use keys of this page's Solana simulations, by address. A Mayan deposit is signed by the wallet first and by its key after it.
  const messageKeys = useRef(new Map<string, PositionMintSigner>());
  async function messageAccount(eco: UniversalEcosystem | null): Promise<string | undefined> {
    if (eco !== 'SOLANA') return undefined;
    // A browser that cannot make the key, or a server that does not take it yet, keeps the earlier order: the server's own key signs at Review.
    const info = await deploymentCapability('universalInfo').catch(() => null);
    const key = info?.ok && info.value.signsAfterWallet ? await createOneUseSigner('UNIVERSAL_MESSAGE').catch(() => null) : null;
    if (!key) return undefined;
    if (messageKeys.current.size >= 4) messageKeys.current.delete(messageKeys.current.keys().next().value!);
    // Forgotten as it signs: one that refused what a wallet returned still serves the same Review.
    messageKeys.current.set(key.address, { address: key.address, sign: message => { messageKeys.current.delete(key.address); return key.sign(message); } });
    return key.address;
  }
  const semanticRetired = Boolean(record && JSON.stringify(record.workflow) !== JSON.stringify(workflow) &&
    !(recovered && workflow.revision === 0 && workflow.nodes.every(n => n.actionType.startsWith('mock-'))));
  const changedRecipient = useRef<string | null>(null);
  /** The remembered run whose record could not be read yet. */
  const [unread, setUnread] = useState<Pointer | null>(null);
  const recipientKey = record ? `${record.id}:${record.review.commitment}` : null;
  function destinationChanged(current: UniversalRecord) {
    const selected = latestSimulationWallets.current.destination;
    if (current.review.recipientKind !== 'CONNECTED_DESTINATION_WALLET') return false;
    const key = `${current.id}:${current.review.commitment}`;
    if (selected && selected !== current.review.recipient) changedRecipient.current = key;
    return changedRecipient.current === key;
  }
  const destinationRetired = Boolean(record && destinationChanged(record));
  const retired = semanticRetired || destinationRetired;
  const signedIn = Boolean(ecosystem && owner && sessions[ecosystem] && sessions[ecosystem] === owner);
  function accept(value: UniversalRecord) {
    visibleRun.current = value.id; setRecord(value);
    const last = value.attempts.at(-1), hash = last?.ecosystem === 'EVM' ? last.transactionHash : null;
    try { window.localStorage.setItem(KEY, JSON.stringify({ id: value.id, ecosystem: ecosystemOfRecord(value), owner: value.owner, ...hash ? { hash, attemptId: value.attempts.at(-1)?.attemptId } : {} })); }
    catch { /* The server run remains authoritative. */ }
  }
  async function refreshRuns(eco: UniversalEcosystem | null = ecosystem) {
    if (!eco) return;
    const listed = await universalRuns(eco).catch(() => null);
    setRuns(listed?.ok ? listed.value : []);
  }
  async function deliverWalletResults(account: string) {
    for (const report of readWalletReports(walletResultStorage(), account)) {
        if (!report.runId.startsWith('xuni-')) continue;
        const r = report.kind === 'HASH' ? await universalReport(report.runId, { kind: 'HASH', hash: report.hash!, attemptId: report.attemptId }).catch(() => null)
          : await universalWalletFailure('EVM', report.runId, { invoked: true, attemptId: report.attemptId, code: report.code ?? 'UNIVERSAL_REJECTED', rejectionCode: report.rejectionCode!,
            calls: [{ method: 'eth_sendTransaction', submission: true, error: { code: report.rejectionCode } }] }).catch(() => null);
        // P0 hotfix: a hash leaves the outbox only once the record holds exactly that hash on that attempt (never an unrecorded one).
        if (r?.ok && (report.kind !== 'HASH' || walletReportRecorded(r.value, report))) forgetWalletReport(walletResultStorage(), report.attemptId);
      }
  }
  useEffect(() => {
    let mounted = true;
    deploymentCapability('universalAvailability').then(mode => { if (mounted) setAvailable(mode !== 'off'); }).catch(() => undefined).finally(() => { if (mounted) setAvailabilityKnown(true); });
    deploymentCapability('universalInfo').then(info => { if (mounted && info.ok) setExecutionEnabled(info.value.executionEnabled); }).catch(() => undefined);
    Promise.all([sharedWalletSession().catch(() => null), sharedSolanaSession().catch(() => null)]).then(async ([evm, sol]) => {
      if (!mounted) return;
      // MASTER-003 (P13): these reads run beside a sign-in made meanwhile, no longer before it: the session that one opened is the newer answer.
      setSessions(now => ({ EVM: now.EVM ?? evm?.account ?? null, SOLANA: now.SOLANA ?? sol?.account ?? null }));
      if (evm?.account) await deliverWalletResults(evm.account);
      const pointer = readPointer();
      if (!pointer || (pointer.ecosystem === 'EVM' ? evm?.account : sol?.account) !== pointer.owner) return;
      await deliverAndResume(pointer);
    }).catch(() => undefined);
    return () => { mounted = false; };
  }, []);
  /**
   * BUILD-FLOFI-EXECUTION-CONTINUITY-FIX-001 (P02): shows the remembered run again from its durable record (a read; nothing is observed, signed or sent). It was
   * read once, when the page opened: a session that came later, or one failed read, left a settling bridge out of the page for the whole visit.
   */
  async function resume(pointer: Pointer) {
    const epoch = operationEpoch.current, result = await universalStatus(pointer.ecosystem, pointer.id).catch(() => null);
    if (!mountedRef.current || operationEpoch.current !== epoch || visibleRun.current) return;
    if (!result?.ok) { setUnread(pointer); return; }
    setUnread(null); setRecord(result.value); setRecovered(true);
  }
  const resumeOnce = useRef(resume); resumeOnce.current = resume;
  /** Resume the stored pointer of a signed-in wallet: a hash saved before the browser closed reaches the server first (never a wallet). */
  async function deliverAndResume(pointer: Pointer) {
    if (pointer.ecosystem === 'EVM' && typeof pointer.attemptId === 'string' && typeof pointer.hash === 'string' && /^0x[0-9a-f]{64}$/.test(pointer.hash))
      await universalReport(pointer.id, { kind: 'HASH', hash: pointer.hash, attemptId: pointer.attemptId }).catch(() => undefined);
    await resumeOnce.current(pointer);
  }
  useVisiblePoll({ due: unread !== null && record === null, id: unread?.id ?? null, everyMs: SETTLEMENT_SYNC_MS, read: async () => { if (unread && !busyRef.current) await resumeOnce.current(unread); } });
  useEffect(() => {
    const proven = (event: Event) => {
      const { namespace, account } = (event as CustomEvent<{ namespace?: string; account?: string }>).detail ?? {}, pointer = readPointer();
      if (account && namespace === 'eip155') setSessions(now => ({ ...now, EVM: account }));
      if (account && namespace === 'solana') setSessions(now => ({ ...now, SOLANA: account }));
      if (visibleRun.current || busyRef.current || !pointer || pointer.owner !== account || namespace !== (pointer.ecosystem === 'EVM' ? 'eip155' : 'solana')) return;
      void (pointer.ecosystem === 'EVM' ? deliverWalletResults(pointer.owner) : Promise.resolve()).catch(() => undefined).then(() => deliverAndResume(pointer));
    };
    // A session that ended, here or as the server's answer, is no longer this store's: the owner's next press asks for the sign-in again.
    const forget = whenSessionChanges(() => setSessions(now => {
      const evm = knownSession('eip155'), sol = knownSession('solana');
      const next = { EVM: evm === undefined || evm === now.EVM ? now.EVM : null, SOLANA: sol === undefined || sol === now.SOLANA ? now.SOLANA : null };
      return next.EVM === now.EVM && next.SOLANA === now.SOLANA ? now : next;
    }));
    window.addEventListener?.(WALLET_PROOF_CHANGED, proven);
    return () => { forget(); window.removeEventListener?.(WALLET_PROOF_CHANGED, proven); };
  }, []);
  // P08: a refusal belongs to the bridge and the wallet it was given for; with another amount, route or wallet it is no longer this bridge's state.
  useEffect(() => { if (!busyRef.current) { setError(null); setCorrelationId(null); } }, [workflow, owner]);
  // A semantic edit after Review clears the unused authorization (fail closed).
  useEffect(() => {
    // With a request in flight the server keeps the authorization as it is: asking again on each answer would never end.
    if (record && semanticRetired && record.phase === 'AUTHORIZED' && !record.attempts.some(a => OBSERVABLE.includes(a.state) || a.state === 'PREPARED'))
      universalInvalidate(ecosystemOfRecord(record), record.id).then(r => { if (r.ok) setRecord(current => current === record ? r.value : current); })
        .catch(() => { if (visibleRun.current === record.id) setError('UNIVERSAL_AUTHORIZATION_INVALIDATION_FAILED'); });
  }, [record, semanticRetired]);
  // A changed source or implicit recipient retires unused authority and leaves any handed-out attempt observable.
  useEffect(() => {
    if (record && (destinationRetired || owner && record.owner !== owner) && record.phase === 'AUTHORIZED' && !record.attempts.some(a => OBSERVABLE.includes(a.state) || a.state === 'PREPARED'))
      universalInvalidate(ecosystemOfRecord(record), record.id, 'WALLET_CHANGED', record.review.commitment).then(r => { if (r.ok) setRecord(current =>
        current?.id === record.id && current.review.commitment === record.review.commitment ? r.value : current); }).catch(() => undefined);
  }, [owner, recipientKey, record?.phase, destinationRetired]);
  async function operation(action: () => Promise<void>) {
    if (busyRef.current) return; const epoch = ++operationEpoch.current; busyRef.current = true; setBusy(true); setError(null); setCorrelationId(null);
    // BUILD-FLOFI-MAINNET-EXEC-002 (review P1): a refusal re-quoted in place leaves no error (its fresh Review is valid; `requoted` explains it).
    try { await action(); } catch (cause) { if (operationEpoch.current !== epoch) return; const code = cause instanceof Error && /^[A-Z][A-Z0-9_]{2,80}$/.test(cause.message) ? cause.message : 'UNIVERSAL_OPERATION_FAILED';
      if (/^WALLET_SESSION_(?:REQUIRED|EXPIRED|INVALID)$/.test(code) && ecosystem) setSessions(now => ({ ...now, [ecosystem]: null }));
      setError(/_REQUOTED_REVIEW_REQUIRED$/.test(code) ? null : code); setCorrelationId(cause instanceof Error && 'correlationId' in cause && typeof cause.correlationId === 'string' && /^[a-f0-9-]{36}$/.test(cause.correlationId) ? cause.correlationId : null); }
    finally { if (operationEpoch.current === epoch) { busyRef.current = false; setBusy(false); } }
  }
  async function connect() { await operation(async () => {
    if (ecosystem === 'SOLANA') await solana.connect('solana:mainnet');
    else { const s = await wallet.session(); if (!s) await wallet.connect(); }
    // Across ecosystems, the destination wallet is the other ecosystem's connected wallet (or an explicit recipient in the form).
    if (destinationBlock === DESTINATION_ISSUE.REQUIRED && destinationEcosystem && destinationEcosystem !== ecosystem) {
      if (destinationEcosystem === 'SOLANA' && !solanaAccount) await solana.connect('solana:mainnet');
      if (destinationEcosystem === 'EVM' && !wallet.account) { const s = await wallet.session(); if (!s) await wallet.connect(); }
    }
  }); }
  /** One sign-in message for the source wallet (no transaction, no funds): the run belongs to this proven account. */
  async function establishSession(interactive = true): Promise<string> {
    if (!ecosystem) throw new Error('UNIVERSAL_BRIDGE_REQUIRED');
    if (ecosystem === 'EVM') {
      let current = await wallet.session(); if (!current && interactive) current = await wallet.connect();
      if (!current) throw new Error('UNIVERSAL_WALLET_REQUIRED');
      if (sessions.EVM === current.account) return current.account;
      const existing = await sessionBeforeSignIn(walletSessionStatus);
      if (existing?.account === current.account) { setSessions(s => ({ ...s, EVM: existing.account })); return existing.account; }
      if (!interactive) throw new Error('WALLET_SESSION_REQUIRED');
      const provider = injected(); if (!provider) throw new Error('UNIVERSAL_WALLET_REQUIRED');
      const { message } = unwrap(await walletSignInChallenge(current.account, Number.parseInt(current.chainId, 16)));
      const signature = await provider.request({ method: 'personal_sign', params: [utf8Hex(message), current.account] });
      if (typeof signature !== 'string') throw new Error('WALLET_SIGNATURE_INVALID');
      const established = unwrap(await walletSignIn(current.account, Number.parseInt(current.chainId, 16), signature));
      setSessions(s => ({ ...s, EVM: established.account })); announceProof('eip155', established.account);
      return established.account;
    }
    const current = solana.session?.chain === 'solana:mainnet' ? solana.session : null;
    if (!current) throw new Error('UNIVERSAL_SOLANA_WALLET_REQUIRED');
    if (sessions.SOLANA === current.account.address) return current.account.address;
    const existing = await sessionBeforeSignIn(solanaSessionStatus);
    if (existing?.account === current.account.address) { setSessions(s => ({ ...s, SOLANA: existing.account })); return existing.account; }
    if (!interactive) throw new Error('WALLET_SESSION_REQUIRED');
    const { message } = unwrap(await solanaSignInChallenge(current.account.address));
    const signature = await signSolanaMessage(current, message, 'WALLET');
    const established = unwrap(await solanaSignIn(current.account.address, signature));
    setSessions(s => ({ ...s, SOLANA: established.account })); announceProof('solana', established.account);
    return established.account;
  }
  async function signIn() { await operation(async () => { await establishSession(); await refreshRuns(); }); }
  async function discover() { await operation(async () => {
    if (!details) throw new Error('UNIVERSAL_BRIDGE_REQUIRED');
    const scope = discoveryScope, snapshot = latest.current, node = snapshot.nodes.find(n => universalBridgeOfWorkflow(snapshot, n.nodeId));
    if (!node) throw new Error('UNIVERSAL_BRIDGE_REQUIRED');
    const result = unwrap(await universalDiscover(bridgeEstimateRequest(node, owner, destinationWallet)));
    if (latest.current === snapshot && latestDiscoveryScope.current === scope) setDiscovery(result);
  }); }
  /** `interactive: false`: the simulation FloFi starts by itself, which opens no wallet selector and asks for no sign-in. */
  async function simulate(adopt?: ReturnType<typeof useRouter>['adoptBridge'], options: SimulateOptions = {}) { await operation(async () => {
    // HOTFIX-WORKFLOW-CONCURRENCY-001: a pending bridge never blocks a new, separate one; earlier runs keep being observed server-side.
    // BUILD-FLOFI-BETA-REGRESSION-FIX-001 (FIX-09): every simulation resolves into a defined outcome. A wallet sign-in the wallet never answers
    // (production 2026-11-18: "Simulando o fluxo…" forever) or a network call that never settles becomes a coded refusal; busy clears and the
    // owner can retry. A late answer is dropped here (nothing after the timed-out await consumes it), never adopted into a newer state.
    const snapshot = latest.current, wallets = latestSimulationWallets.current;
    if (latestDestinationBlock.current) throw new Error(latestDestinationBlock.current);
    const account = await bounded(establishSession(options.interactive !== false), SIGNIN_TIMEOUT_MS, 'UNIVERSAL_WALLET_SIGNIN_TIMEOUT');
    const current = () => latest.current === snapshot && universalSimulationWalletsCurrent(wallets, latestSimulationWallets.current, account);
    if (!current()) return;
    if (adopt && executionEnabled && ecosystem === 'EVM' && destinationEcosystem === 'EVM' &&
        details?.fields.providers.some(id => id === 'lifi' || id === 'across') &&
        (!record || retired || record.phase === 'PREPARED' && !record.authorization && !record.attempts.length)) {
      const prepared = await bounded(prepareEvmBridge(snapshot, account), SIMULATION_TIMEOUT_MS, 'UNIVERSAL_SIMULATION_TIMEOUT');
      if (!current()) return;
      const winner = unwrap(prepared);
      if (winner.record.format === 'flofi.router-run.v1') return bounded(adopt(snapshot, winner.record, winner.session), SIMULATION_TIMEOUT_MS, 'UNIVERSAL_SIMULATION_TIMEOUT');
      setRecovered(false); accept(winner.record); void refreshRuns();
      return;
    }
    const result = await bounded(messageAccount(ecosystem).then(key => universalSimulate(snapshot, account, wallets.destination ?? undefined, key)), SIMULATION_TIMEOUT_MS, 'UNIVERSAL_SIMULATION_TIMEOUT');
    if (!current()) return;
    const value = unwrap(result);
    setRecovered(false); accept(value); void refreshRuns();
  }); }
  async function refresh() { await operation(async () => {
    if (!record) throw new Error('UNIVERSAL_RUN_MISSING');
    // Not gated on the destination (wallet-execution review): a refresh of an existing run keeps its reviewed recipient on the server when no
    // destination wallet is resolved now (`refresh` in server/universal-router/service.ts), exactly as the automatic re-quote at Execute does.
    const snapshot = latest.current, wallets = latestSimulationWallets.current;
    if (!universalSimulationWalletsCurrent(wallets, wallets, record.owner)) return;
    const result = await bounded(messageAccount(ecosystemOfRecord(record)).then(key => universalRefresh(ecosystemOfRecord(record), record.id, wallets.destination ?? undefined, key)), SIMULATION_TIMEOUT_MS, 'UNIVERSAL_SIMULATION_TIMEOUT');
    if (latest.current !== snapshot || !universalSimulationWalletsCurrent(wallets, latestSimulationWallets.current, record.owner)) return;
    accept(unwrap(result));
  }); }
  async function review() { await operation(async () => {
    if (!record || retired || destinationChanged(record)) throw new Error('UNIVERSAL_SIMULATION_REQUIRED');
    accept(unwrap(await universalReview(ecosystemOfRecord(record), record.id, record.review.commitment, record.workflow)));
    // The owner authorized the re-quoted Review: what changed since the earlier one is no longer news.
    setRequoted(null);
  }); }
  /**
   * BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P11): the shared schedule, which outlasts a read that did not answer. It stops once the wallet request itself has a
   * final result (the bridge then settles through the durable record below), when another run is shown or when the page unmounts.
   */
  async function poll(eco: UniversalEcosystem, id: string) {
    const shown = () => mountedRef.current && visibleRun.current === id, until = Date.now() + HELD_FOLLOW_MS;
    const read = async () => {
      const observed = await universalObserve(eco, id); if (!observed.ok) throw new Error(observed.code);
      if (shown()) accept(observed.value);
      return observed.value;
    };
    following.current++;
    const followed = await observeUntilSettled(read, value => value.verdict !== 'PENDING' || !OBSERVABLE.includes(value.attempts.at(-1)?.state ?? ''),
    { active: () => shown() && Date.now() < until, timeoutMs: OBSERVATION_TIMEOUT_MS, transient: observationTransient }).catch(() => undefined).finally(() => { following.current--; });
    if (!stepWaits || !followed?.settled || followed.value?.verdict !== 'PENDING' || followed.value.credit || followed.value.attempts.at(-1)?.state !== 'CONFIRMED' || !shown()) return;
    following.current++;
    void followDelivery(read, shown).finally(() => { following.current--; });
  }
  async function observe() { await operation(async () => {
    if (!record) throw new Error('UNIVERSAL_RUN_MISSING');
    if (ecosystemOfRecord(record) === 'EVM') await deliverWalletResults(record.owner);
    accept(unwrap(await universalObserve(ecosystemOfRecord(record), record.id))); void refreshRuns(ecosystemOfRecord(record));
  }); }
  async function open(runId: string) { await operation(async () => { if (!ecosystem) throw new Error('UNIVERSAL_BRIDGE_REQUIRED'); accept(unwrap(await universalStatus(ecosystem, runId))); setRecovered(true); }); }
  async function loadRuns() { await operation(async () => { await refreshRuns(); }); }
  async function switchNetwork() { await operation(async () => {
    const chainHex = record && record.review.source.ecosystem === 'EVM' ? '0x' + record.review.source.chainId.toString(16)
      : details && UNIVERSAL_NETWORKS[details.source].evmChainId ? '0x' + UNIVERSAL_NETWORKS[details.source].evmChainId!.toString(16) : null;
    if (chainHex) await wallet.switchTo(chainHex as Parameters<typeof wallet.switchTo>[0]);
  }); }
  async function executeEvm(current: UniversalRecord) {
    const src = current.review.source;
    if (src.ecosystem !== 'EVM') throw new Error('UNIVERSAL_WRONG_ECOSYSTEM');
    const chain = '0x' + src.chainId.toString(16);
    const connected = await wallet.session();
    if (!connected) throw new Error('UNIVERSAL_WALLET_REQUIRED');
    if (connected.chainId !== chain) throw new Error('UNIVERSAL_WRONG_CHAIN');
    if (connected.account !== current.owner || sessions.EVM !== current.owner) throw new Error('UNIVERSAL_WRONG_OWNER');
    const provider = injected(); if (!provider) throw new Error('UNIVERSAL_WALLET_REQUIRED');
    const snapshot = current.workflow, editing = latest.current, id = current.id;
    const diagnostic: UniversalWalletDiagnostic = { invoked: false, calls: [], code: 'UNIVERSAL_WALLET_PREFLIGHT' };
    const request = async (method: string, params: unknown[] = []) => {
      const call: UniversalWalletDiagnostic['calls'][number] = { method, ...method === 'eth_sendTransaction' ? { submission: true } : {} }; diagnostic.calls.push(call);
      try { const result = await provider.request({ method, ...params.length ? { params } : {} }); call.result = typeof result === 'string' ? result.slice(0, 200) : null; return result; }
      catch (cause) { call.error = errorValue(cause); throw cause; }
    };
    const validateSession = async () => {
      const accounts = await request('eth_accounts'), chainId = await request('eth_chainId');
      if (latest.current !== editing) throw new Error('UNIVERSAL_SEMANTIC_REVISION_CHANGED');
      if (injected() !== provider) throw new Error('UNIVERSAL_WALLET_PROVIDER_CHANGED');
      if (destinationChanged(current)) throw new Error('UNIVERSAL_WALLET_CHANGED_REVIEW_REQUIRED');
      if (!Array.isArray(accounts) || typeof accounts[0] !== 'string' || accounts[0].toLowerCase() !== current.owner) throw new Error('UNIVERSAL_WRONG_OWNER');
      if (typeof chainId !== 'string' || chainId.toLowerCase() !== chain) throw new Error('UNIVERSAL_WRONG_CHAIN');
    };
    const acceptCurrent = (value: UniversalRecord) => { if (visibleRun.current === id) accept(value); };
    let prepared = false, handedOff = false, attemptId = '';
    try {
      await validateSession();
      assertFloFiReviewTime(provider, current.review.expiresAt, current.review.deadlines.quoteExpiresAt);
      const begun = unwrap(await universalBegin('EVM', id, connected.account, snapshot, current.review.commitment, automationId));
      acceptCurrent(begun.record); prepared = true; attemptId = begun.attempt.attemptId; diagnostic.attemptId = attemptId;
      if (begun.ecosystem !== 'EVM') throw new Error('UNIVERSAL_TRANSACTION_ARTIFACT_CHANGED');
      const tx = { ...begun.transaction, nonce: '0x' + BigInt(begun.attempt.ecosystem === 'EVM' ? begun.attempt.nonce : '0').toString(16) };
      // The wallet request must be one of the reviewed calls, byte for byte (target, data, value).
      if (tx.from !== current.owner || tx.chainId !== chain || !src.calls.some(c => c.to === tx.to && c.data === tx.data && BigInt(c.value) === BigInt(tx.value)))
        throw new Error('UNIVERSAL_TRANSACTION_ARTIFACT_CHANGED');
      await validateSession();
      // BUILD-FLOFI-UX-FIX-003 (as the Router does): the wallet's own view of the next transaction number must be the reviewed one. A request the
      // wallet would queue behind another (or a wallet RPC that disagrees with FloFi's) is stopped before signing, never sent with a clashing nonce.
      // BUILD-P0-MAINNET-EXECUTION-RELIABILITY: the disagreement is classified (`domain/wallet-nonce.ts`); only a wallet view that LAGS the chain is
      // read again (bounded, session re-validated before each read). The evidence travels with the pre-send refusal for support.
      const nonceEvidence = await observeWalletNonce({ reviewed: BigInt(tx.nonce), read: () => request('eth_getTransactionCount', [current.owner, 'pending']),
        stillCurrent: async () => { if (visibleRun.current !== id) throw new Error('UNIVERSAL_RUN_CHANGED'); await validateSession(); } });
      const nonceRefusal = walletNonceRefusal('UNIVERSAL', nonceEvidence);
      if (nonceRefusal) { diagnostic.nonce = nonceEvidence; throw new Error(nonceRefusal); }
      await validateSession();
      acceptCurrent(unwrap(await universalHandoff(id, attemptId)));
      handedOff = true;
      if (visibleRun.current !== id) throw new Error('UNIVERSAL_RUN_CHANGED');
      await validateSession();
      setSigning(true); diagnostic.invoked = true;
      let hash: unknown;
      // Release only the local operation latch. The durable attempt and nonce fence forbid a duplicate send.
      busyRef.current = false; setBusy(false);
      // P05: FloFi Wallet signs only for the reviewed run it is told about (no effect on any other wallet).
      bindFloFiSigning(provider, explicitSigningContext('universal-evm-bridge', id));
      try { hash = await watchWalletResponse(provider, () => request('eth_sendTransaction', [tx]), () => {
        setSigning(false);
        void universalReport(id, { kind: 'UNKNOWN', attemptId }).then(r => { if (r.ok) acceptCurrent(r.value); }).catch(() => undefined);
      }); } finally { setSigning(false); }
      if (typeof hash !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(hash)) throw new Error('UNIVERSAL_SUBMISSION_UNKNOWN');
      rememberWalletReport(walletResultStorage(), { runId: id, attemptId, owner: current.owner, kind: 'HASH', hash: hash.toLowerCase() });
      try { if (visibleRun.current === id) window.localStorage.setItem(KEY, JSON.stringify({ id, ecosystem: 'EVM', owner: current.owner, attemptId, hash: hash.toLowerCase() })); } catch { /* Reported next. */ }
      const reported = unwrap(await universalReport(id, { kind: 'HASH', hash: hash.toLowerCase(), attemptId }));
      acceptCurrent(reported);
      if (walletReportRecorded(reported, { attemptId, kind: 'HASH', hash: hash.toLowerCase() })) forgetWalletReport(walletResultStorage(), attemptId);
    } catch (cause) {
      if (!handedOff && cause instanceof Error && isBitcoinQuotePolicyRefusal(cause.message)) throw cause;
      const send = diagnostic.calls.find(c => c.submission), sendError = send?.error as { code?: unknown } | undefined;
      const refused = Boolean(send) && send!.result === undefined && typeof sendError?.code === 'number' && REFUSALS.includes(sendError.code);
      // A server-side handoff revalidation already retired this prepared request. Use the resulting Review state.
      if (prepared && !handedOff && cause instanceof Error && ['ROUTE_CHANGED', 'UNIVERSAL_REVIEW_EXPIRED'].includes(cause.message)) {
        const status = await universalStatus('EVM', id);
        if (status.ok) throw Object.assign(cause, { interim: status.value });
        throw cause;
      }
      if (refused) diagnostic.rejectionCode = sendError!.code as number;
      diagnostic.code = refused ? sendError!.code === 4001 ? 'UNIVERSAL_REJECTED' : sendError!.code === 4100 ? 'UNIVERSAL_WALLET_UNAUTHORIZED' : 'UNIVERSAL_WALLET_METHOD_UNSUPPORTED' : !diagnostic.invoked ? (cause instanceof Error && /^UNIVERSAL_[A-Z0-9_]+$/.test(cause.message) ? cause.message
        : 'UNIVERSAL_RPC_ERROR_BEFORE_WALLET_SUBMISSION') : 'UNIVERSAL_SUBMISSION_UNKNOWN';
      if (handedOff && !diagnostic.invoked) {
        // After durable handoff, the server retains the attempt until it has independent proof of the outcome.
        const reported = await universalReport(id, { kind: 'UNKNOWN', attemptId });
        if (reported.ok) acceptCurrent(reported.value);
        throw new Error(diagnostic.code, { cause });
      }
      if (refused) rememberWalletReport(walletResultStorage(), { runId: id, attemptId, owner: current.owner, kind: 'REJECTED', code: diagnostic.code, rejectionCode: diagnostic.rejectionCode! });
      if (prepared && (!diagnostic.invoked || refused)) {
        const failure = await universalWalletFailure('EVM', id, diagnostic); if (failure.ok) forgetWalletReport(walletResultStorage(), attemptId);
        // Review round 3: a hand-off refusal that execute() re-quotes in place shows no interim record (its cancelled attempt would read "needs
        // attention" while the fresh quote is fetched); execute() accepts the refreshed run, or this record when no re-quote happens.
        if (failure.ok && !diagnostic.invoked && REQUOTE_IN_PLACE.test(diagnostic.code)) throw Object.assign(new Error(diagnostic.code, { cause }), { interim: failure.value });
        if (failure.ok) acceptCurrent(failure.value);
        throw new Error(floFiRefusalCode(cause) ?? diagnostic.code, { cause });
      }
      if (diagnostic.invoked) {
        // The request may have reached the network: never resend, only observe.
        const report = await universalReport(id, { kind: 'UNKNOWN', code: diagnostic.code, attemptId }); if (report.ok) acceptCurrent(report.value);
        throw new Error('UNIVERSAL_SUBMISSION_UNKNOWN_OBSERVE_EXISTING', { cause });
      }
      if (cause instanceof Error && /ROUTE_CHANGED|STATE_CHANGED|REVIEW_EXPIRED/.test(cause.message)) { const r = await universalStatus('EVM', id); if (r.ok) acceptCurrent(r.value); }
      throw cause;
    }
    await poll('EVM', id);
  }
  async function executeSolana(current: UniversalRecord) {
    const session = solana.session;
    if (!session || session.chain !== 'solana:mainnet') throw new Error('UNIVERSAL_SOLANA_WALLET_REQUIRED');
    if (session.account.address !== current.owner || sessions.SOLANA !== current.owner) throw new Error('UNIVERSAL_WRONG_OWNER');
    const snapshot = current.workflow, mayan = current.review.source.ecosystem === 'SOLANA' ? current.review.source.mayan : undefined, key = mayan?.signsAfterWallet ? messageKeys.current.get(mayan.messageAccount) : undefined;
    const begun = unwrap(await universalBegin('SOLANA', current.id, session.account.address, snapshot, current.review.commitment, automationId)); accept(begun.record);
    if (begun.ecosystem !== 'SOLANA' || begun.walletChain !== session.chain) throw new Error('UNIVERSAL_WRONG_CLUSTER');
    let signed: string;
    const validateSession = () => {
      if (latestSolana.current !== session) throw new Error('UNIVERSAL_WALLET_CHANGED');
      if (destinationChanged(current)) throw new Error('UNIVERSAL_WALLET_CHANGED_REVIEW_REQUIRED');
      if (JSON.stringify(latest.current) !== JSON.stringify(snapshot)) throw new Error('UNIVERSAL_SEMANTIC_REVISION_CHANGED');
    };
    setSigning(true);
    try {
      // The sole owner-signature request, reachable only from the owner's Execute click. Phantom may add verified Lighthouse assertions and its own fee under the Review's maximum.
      // BUILD-FLOFI-MULTICHAIN-COVERAGE-001 (P03): FloFi Wallet (Privy) signs only for this reviewed run (no effect on any other wallet).
      bindFloFiSigning(session.wallet, signingContextOf(current.id, 'crosschain-universal'));
      signed = key ? await signWithMessageAccount(session, begun.unsignedTransaction, current.review.source.ecosystem === 'SOLANA' ? current.review.source.message : '', key, validateSession, bridgeFeeAuthorization(current.review.source))
        : await signWithSolanaWallet(session, begun.unsignedTransaction, 'UNIVERSAL', validateSession);
      validateSession();
    } catch (cause) {
      const value = cause as { code?: unknown; name?: unknown; message?: unknown } | null;
      const code = cause instanceof Error && /^UNIVERSAL_[A-Z_]+$/.test(cause.message) ? cause.message
        : value && (value.code === 4001 || /reject|declin|denied|cancel/i.test(String(value.name ?? '') + String(value.message ?? ''))) ? 'UNIVERSAL_WALLET_REJECTED' : 'UNIVERSAL_WALLET_SIGN_FAILED';
      const recorded = await universalWalletFailure('SOLANA', current.id, { attemptId: begun.attempt.attemptId, invoked: true,
        calls: [{ method: 'solana:signTransaction', error: errorValue(cause) }], code });
      if (recorded.ok) accept(recorded.value);
      // BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P10): FloFi Wallet's own reason is shown as it is; the run records this flow's closed wallet code.
      throw new Error(floFiWalletCodeOf(cause) ?? code, { cause });
    } finally { setSigning(false); }
    const submitted = await universalSubmit(current.id, signed).catch(() => null);
    if (submitted?.ok) accept(submitted.value);
    else {
      // P02: the transaction may have been sent although no answer came back. Its record says so: it is read and followed, never signed or sent again.
      const refused = submitted && !submissionUnanswered(submitted.code) ? submitted : null;
      const held = refused ? await universalStatus('SOLANA', current.id).then(value => value.ok ? value.value : null, () => null)
        : await lostSubmission({ status: () => universalStatus('SOLANA', current.id), observe: () => universalObserve('SOLANA', current.id), state: (value: UniversalRecord) => value.attempts.at(-1)?.state });
      if (held && visibleRun.current === current.id) accept(held);
      if (refused) unwrap(refused);
      const last = held?.attempts.at(-1);
      if (last?.state === 'CANCELLED') throw new Error('UNIVERSAL_WALLET_NOT_SUBMITTED');
      if (!last?.transactionHash) throw new Error('UNIVERSAL_SUBMISSION_UNKNOWN_OBSERVE_EXISTING');
    }
    await poll('SOLANA', current.id);
  }
  async function execute() { await operation(async () => {
    if (!record || retired || visibleRun.current !== record.id || destinationChanged(record) || record.phase !== 'AUTHORIZED' || record.authorization !== record.review.commitment) throw new Error('UNIVERSAL_REVIEW_REQUIRED');
    const eco = ecosystemOfRecord(record), reviewed = record;
    /** The wallet may answer after another run took the page: an older run is then neither re-quoted nor shown in its place. */
    const own = () => visibleRun.current === reviewed.id, acceptOwn = (value: UniversalRecord) => { if (own()) accept(value); };
    // KAN-164: after a reload, or in another tab, the one-use key of this Review is gone and it can no longer be signed. Nothing was asked of the wallet: a fresh
    // Review of the same run, with a key of this page, is shown for a new authorization, as for a quote that expired.
    const mayan = reviewed.review.source.ecosystem === 'SOLANA' ? reviewed.review.source.mayan : undefined;
    if (mayan?.signsAfterWallet && !messageKeys.current.has(mayan.messageAccount)) {
      const refreshed = unwrap(await universalRefresh(eco, reviewed.id, undefined, await messageAccount(eco)));
      acceptOwn(refreshed);
      if (own()) setRequoted({ code: 'UNIVERSAL_REVIEW_EXPIRED', runId: reviewed.id, changes: bridgeReviewChanges(reviewed.review, refreshed.review) });
      throw new Error('UNIVERSAL_REQUOTED_REVIEW_REQUIRED');
    }
    try { await (eco === 'EVM' ? executeEvm(record) : executeSolana(record)); }
    catch (cause) {
      if (cause instanceof Error && isBitcoinQuotePolicyRefusal(cause.message)) {
        const status = await universalStatus(eco, reviewed.id).catch(() => null);
        if (status?.ok) acceptOwn(status.value);
        throw cause;
      }
      // BUILD-FLOFI-MAINNET-EXEC-002: a refusal before any wallet request (route or fee moved, Review expired) leaves the run re-quotable in place:
      // fresh quote, simulation and Review on the same run and workflow; only the material values that moved are shown, then a new authorization.
      if (cause instanceof Error && REQUOTE_IN_PLACE.test(cause.message) && own()) {
        const interim = (cause as { interim?: UniversalRecord }).interim ?? null;
        // A status or refresh call that throws (transport) still shows the latest record read, never the attempt as still being prepared.
        const current = await universalStatus(eco, reviewed.id).catch(failure => { if (interim) acceptOwn(interim); throw failure; });
        const fallback = () => { const value = current.ok ? current.value : interim; if (value) acceptOwn(value); };
        if (!current.ok || !requotableInPlace(current.value)) fallback();
        else {
          // Review P2: an automatic re-quote keeps the REVIEWED recipient (the server reuses it); only the owner's own Refresh may pick another.
          const refreshed = await universalRefresh(eco, reviewed.id, undefined, await messageAccount(eco)).catch(failure => { fallback(); throw failure; });
          if (refreshed.ok) {
            acceptOwn(refreshed.value);
            if (own()) setRequoted({ code: cause.message, runId: reviewed.id, changes: bridgeReviewChanges(reviewed.review, refreshed.value.review) });
            throw new Error('UNIVERSAL_REQUOTED_REVIEW_REQUIRED', { cause });
          }
          fallback();
          if (isProviderRouteRefusal(refreshed.code)) throw new Error(refreshed.code, { cause });
        }
      }
      throw cause;
    }
    void refreshRuns(eco);
  }); }
  // BUILD-FLOFI-EXECUTION-UX-RELIABILITY-001 (EXEC-02): a settling run follows the worker's reconciliation from its durable record (no chain read).
  useSettlementSync({ record, busy: () => busyRef.current || following.current > 0, epoch: () => operationEpoch.current, visible: () => visibleRun.current,
    read: shown => universalStatus(ecosystemOfRecord(shown), shown.id), accept: value => { accept(value); if (value.verdict !== 'PENDING') setError(null); } });
  return <Context.Provider value={{ available, availabilityKnown, executionEnabled, details, ecosystem, owner, destinationWallet, record, discovery, busy, signing, error, correlationId, retired, destinationRetired, recovered, runs,
    signedIn, connect, signIn, discover, simulate, refresh, review, execute, observe, open, loadRuns, switchNetwork,
    requoted: requoted && requoted.runId === record?.id ? requoted : null, ownDestinations, solanaWallet: resolvedAddress(destinations.solana), destination, destinationIssue: destinationBlock }}>
    {signing && <p role="status">{tr('Open your wallet to approve or reject. You can navigate and check status while waiting.')}</p>}
    <div data-universal-wallet-pending={signing ? 'true' : undefined}>{children}</div></Context.Provider>;
}
export function useUniversalRouter() { const value = useContext(Context); if (!value) throw new Error('UNIVERSAL_ROUTER_PROVIDER_MISSING'); return value; }
