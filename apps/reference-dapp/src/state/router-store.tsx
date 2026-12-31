// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { useLocale } from '../i18n/locale';
import { watchWalletResponse, walletResultStorage, rememberWalletReport, forgetWalletReport, readWalletReports, walletReportRecorded } from './wallet-request-lifecycle';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { matchesCertifiedBridge } from '../server/universal-router/requests';
import { useWorkflow } from './workflow-store';
import { injected, useBuild009Wallet, type SimulateOptions } from './build009-wallet-store';
import { routerBegin, routerHandoff, routerInfo, routerInvalidate, routerObserve, routerRefresh, routerReport, routerReview, routerRuns,
  routerSimulate, routerStatus, routerWalletFailure, type RouterRunSummary } from '../app/router-action';
import { walletSessionStatus, walletSignIn, walletSignInChallenge, walletSignOut } from '../app/wallet-session-action';
import { ROUTER_NETWORK_OPTIONS, routerNetworkOf, type RouterNetwork } from '../domain/router-authoring';
import { bridgeReviewChanges, REQUOTE_IN_PLACE, requotableInPlace, type BridgeReviewChange } from '../domain/bridge-review-recovery';
import type { RouterRecord, RouterWalletDiagnostic } from '../server/router-service';
import type { WalletSession } from '../server/wallet-session';
import { observeWalletNonce, walletNonceRefusal } from '../domain/wallet-nonce';
import { assertFloFiReviewTime, bindFloFiSigning } from '../wallet/flofi-wallet-channel';
import { floFiRefusalCode, routerSigningContext } from '../wallet/flofi-signing';
import { useSettlementSync } from './settlement-sync';
import { followDelivery, OBSERVATION_TIMEOUT_MS, observationTransient, observeUntilSettled } from '../domain/observation-schedule';
import { SETTLING_ATTEMPT_STATES } from '../domain/settlement-sync';
import { okResult, probeOnce } from './capability-probe';
import { announceProof, sessionEnded, sharedWalletSession, sessionBeforeSignIn } from './session-status';
import { standInEvmProvider } from '../wallet/evm-discovery';
import { deploymentCapability } from './capability-snapshot';
/** P06: the router networks' modes, asked once per page while they are all enabled (an `off` may be momentary and is asked again). */
/** P02 (FIX-004): the router networks' modes come with the page's deployment capability answer (one server action for every store). */
const routerModes = () => deploymentCapability('routerModes');

/**
 * BUILD-ROUTER-001 browser state for the Cross-chain Router. The server-held run is authoritative; this store only
 * keeps a pointer (run id, owner and the last wallet hash) so a reload resumes observation. The only submission point is
 * the owner's Execute click, after a durable handoff and fresh account/chain/nonce checks.
 * BUILD-JOURNEY-001: the network follows the authored bridge (mainnet or testnet). Every call runs as the signed-in wallet
 * session (one EIP-4361 signature; no transaction); the signed-in wallet's runs are listed from the server, so any browser
 * can recover them. When the connected account changes, an unused authorization of the previous account is cleared and
 * that session ends: another wallet never sees, authorizes or resumes the run.
 */
const KEY: Readonly<Record<RouterNetwork, string>> = { mainnet: 'flofi:crosschain-router:run', testnet: 'flofi:crosschain-router-testnet:run',
  'base-to-robinhood': 'flofi:crosschain-router-base-to-robinhood:run', 'robinhood-to-base': 'flofi:crosschain-router-robinhood-to-base:run',
  'arbitrum-to-robinhood': 'flofi:crosschain-router-arbitrum-to-robinhood:run', 'robinhood-to-arbitrum': 'flofi:crosschain-router-robinhood-to-arbitrum:run',
  'arbitrum-to-base': 'flofi:crosschain-router-arbitrum-to-base:run',
  'ethereum-to-base': 'flofi:crosschain-router-ethereum-to-base:run',
  'base-to-ethereum': 'flofi:crosschain-router-base-to-ethereum:run',
  'ethereum-to-arbitrum': 'flofi:crosschain-router-ethereum-to-arbitrum:run',
  'arbitrum-to-ethereum': 'flofi:crosschain-router-arbitrum-to-ethereum:run',
  'ethereum-to-robinhood': 'flofi:crosschain-router-ethereum-to-robinhood:run',
  'robinhood-to-ethereum': 'flofi:crosschain-router-robinhood-to-ethereum:run' };
const NETWORKS = Object.keys(KEY) as RouterNetwork[];
/** Resume order: the testnet journey first (as before BUILD-RH-002), then the real-funds routes. */
const RESUME: readonly RouterNetwork[] = ['testnet', ...NETWORKS.filter(n => n !== 'testnet')];
const REFUSALS = [4001, 4100, 4200];
const ACTIVE = ['PREPARED', 'SUBMITTING', 'SUBMISSION_RESULT_UNKNOWN', 'PENDING'];
type Pointer = { id: string; attemptId?: string; owner?: string; hash?: string };
type Store = { network: RouterNetwork; available: boolean; availability: Readonly<Record<RouterNetwork, boolean>>;
  /** BUILD-FLOFI-CHAT-E2E-FIX-002: false until every network's availability answered. */ availabilityKnown: boolean; executionEnabled: boolean; record: RouterRecord | null;
  busy: boolean; signing: boolean; error: string | null; retired: boolean; recovered: boolean; session: WalletSession | null; sessionReady: boolean;
  runs: readonly RouterRunSummary[]; notice: string | null;
  /** BUILD-FLOFI-MAINNET-EXEC-002: the last automatic in-place re-quote (the refusal code and the material values it changed), or null. */
  requoted: { readonly code: string; readonly runId: string; readonly changes: readonly BridgeReviewChange[] } | null;
  adoptBridge(snapshot: SemanticWorkflow, prepared: RouterRecord, session: WalletSession): Promise<void>;
  simulate(options?: SimulateOptions): Promise<void>; refresh(): Promise<void>; review(): Promise<void>; execute(): Promise<void>; observe(): Promise<void>; switchNetwork(): Promise<void>;
  signIn(): Promise<void>; signOut(): Promise<void>; open(runId: string): Promise<void>; loadRuns(): Promise<void> };
const Context = createContext<Store | null>(null);
function errorValue(value: unknown): unknown {
  if (!value || typeof value !== 'object') return typeof value === 'string' ? value.slice(0, 512) : value ?? null;
  const v = value as { code?: unknown; message?: unknown };
  return { code: typeof v.code === 'number' || typeof v.code === 'string' ? v.code : null, message: typeof v.message === 'string' ? v.message.slice(0, 512) : null };
}
const unwrap = <T,>(result: { ok: true; value: T } | { ok: false; code: string }): T => { if (!result.ok) throw new Error(result.code); return result.value; };
const utf8Hex = (text: string) => '0x' + Array.from(new TextEncoder().encode(text), b => b.toString(16).padStart(2, '0')).join('');
/** The network a stored run belongs to (its reviewed source and destination chains). */
const networkOfRecord = (record: RouterRecord): RouterNetwork | null =>
  NETWORKS.find(n => ROUTER_NETWORK_OPTIONS[n].pair.source.chainId === record.review.intent.sourceChain &&
    ROUTER_NETWORK_OPTIONS[n].pair.destination.chainId === record.review.intent.destinationChain) ?? null;
function readPointer(network: RouterNetwork): Pointer | null {
  try {
    const value = JSON.parse(window.localStorage.getItem(KEY[network]) ?? 'null') as Pointer | null;
    return value && typeof value.id === 'string' && /^xroute-[a-f0-9]{32}$/.test(value.id) ? value : null;
  } catch { return null; }
}

/** The store's own signal that a refused request was re-quoted in place (the fresh Review is valid; nothing was sent). */
export const REQUOTED_IN_PLACE = /_REQUOTED_REVIEW_REQUIRED$/;
export function RouterProvider({ children, approving = false }: { children: ReactNode; /** The step of an approved workflow run: the steps after it are the run's, not this page's. */ readonly approving?: boolean }) {
  const { t: tr } = useLocale();
  const { runtimeWorkflow, selectBridgeRuntime, sequence } = useWorkflow(), wallet = useBuild009Wallet();
  const stepWaits = approving || Boolean(sequence && sequence.cursor < sequence.steps.length - 1);
  const [record, setRecord] = useState<RouterRecord | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const [signing, setSigning] = useState(false), [executionEnabled, setExecutionEnabled] = useState(false);
  const [availability, setAvailability] = useState<Record<RouterNetwork, boolean>>(() => Object.fromEntries(NETWORKS.map(n => [n, false])) as Record<RouterNetwork, boolean>);
  const [availabilityKnown, setAvailabilityKnown] = useState(false);
  const [recovered, setRecovered] = useState(false), [session, setSession] = useState<WalletSession | null>(null), [sessionReady, setSessionReady] = useState(false);
  const [runs, setRuns] = useState<readonly RouterRunSummary[]>([]), [notice, setNotice] = useState<string | null>(null);
  const [requoted, setRequoted] = useState<Store['requoted']>(null);
  const workflow = runtimeWorkflow as unknown as SemanticWorkflow;
  const recordNetwork = record ? networkOfRecord(record) : null;
  // The default is for the idle panel only. Simulation and wallet switches require an authored or recovered route.
  const activeNetwork = routerNetworkOf(workflow) ?? recordNetwork, network = activeNetwork ?? 'mainnet';
  const latest = useRef(workflow); latest.current = workflow;
  const latestWallet = useRef(wallet); latestWallet.current = wallet;
  const latestSession = useRef(session); latestSession.current = session;
  const busyRef = useRef(false), operationEpoch = useRef(0), following = useRef(0), mountedRef = useRef(true);
  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);
  const visibleRun = useRef(record?.id); visibleRun.current = record?.id;
  const visibleRecord = useRef(record); visibleRecord.current = record;
  /** The saved run being read back, so that a bridge prepared meanwhile is compared with it before it takes its place. */
  const resuming = useRef<Promise<unknown>>(Promise.resolve());
  // A recovered run stays visible on the untouched template; any other workflow change retires its Review.
  const retired = Boolean(record && JSON.stringify(record.workflow) !== JSON.stringify(workflow) &&
    !(recovered && workflow.revision === 0 && workflow.nodes.every(n => n.actionType.startsWith('mock-'))));
  function accept(value: RouterRecord, expected?: RouterNetwork) {
    // Only the signed-in wallet's run is shown; a late answer for a previous session never repaints the view.
    const route = networkOfRecord(value);
    if (!route || expected && expected !== route || value.owner !== latestSession.current?.account) return false;
    visibleRun.current = value.id; visibleRecord.current = value; setRecord(value);
    const hash = value.attempts.at(-1)?.transactionHash;
    try { window.localStorage.setItem(KEY[route], JSON.stringify({ id: value.id, owner: value.owner, ...hash ? { hash, attemptId: value.attempts.at(-1)?.attemptId } : {} })); }
    catch { /* The server run remains authoritative. */ }
    return true;
  }
  async function refreshRuns(net: RouterNetwork = network) {
    const listed = await routerRuns(net).catch(() => null);
    setRuns(listed?.ok ? listed.value : []);
  }
  async function deliverWalletResults(account: string) {
    for (const report of readWalletReports(walletResultStorage(), account)) {
      if (!report.runId.startsWith('xroute-') || !NETWORKS.includes(report.network as RouterNetwork)) continue;
      const net = report.network as RouterNetwork;
      const result = report.kind === 'HASH' ? await routerReport(net, report.runId, { kind: 'HASH', hash: report.hash!, attemptId: report.attemptId }).catch(() => null)
        : await routerWalletFailure(net, report.runId, { invoked: true, attemptId: report.attemptId, code: report.code ?? 'ROUTER_REJECTED', rejectionCode: report.rejectionCode!,
          calls: [{ method: 'eth_sendTransaction', submission: true, error: { code: report.rejectionCode } }] }).catch(() => null);
      // P0 hotfix: a delivered hash leaves the outbox only once the record holds exactly that hash on that attempt (an earlier attempt's
      // identical re-report is now answered with the record); a hash the server has not recorded stays for a later delivery.
      if (result?.ok && (report.kind !== 'HASH' || walletReportRecorded(result.value, report))) forgetWalletReport(walletResultStorage(), report.attemptId);
    }
  }
  /** Resumes a stored pointer of the signed-in wallet: a hash saved before the browser closed reaches the server first (never a wallet). */
  function resume(current: WalletSession) { const work = resumeSaved(current); resuming.current = work.catch(() => undefined); return work; }
  async function resumeSaved(current: WalletSession) {
    await deliverWalletResults(current.account);
    for (const net of RESUME) {
      const pointer = readPointer(net);
      if (!pointer || pointer.owner !== current.account) continue;
      if (typeof pointer.attemptId === 'string' && typeof pointer.hash === 'string' && /^0x[0-9a-f]{64}$/.test(pointer.hash)) await routerReport(net, pointer.id, { kind: 'HASH', hash: pointer.hash, attemptId: pointer.attemptId }).catch(() => undefined);
      const result = await routerStatus(net, pointer.id).catch(() => null);
      // BUILD-FLOFI-EXECUTION-CONSISTENCY-001: a run accepted since the page opened is the current one; the saved run stays in the Dashboard.
      if (visibleRun.current) return;
      if (result?.ok && networkOfRecord(result.value) === net && result.value.owner === current.account && latestSession.current?.account === current.account) {
        visibleRecord.current = result.value; setRecord(result.value); setRecovered(true); return;
      }
    }
  }
  /**
   * Another account is connected: clear the previous account's unused authorization (the open run, or its stored pointer when the
   * switch happened while the page was closed), end that session and hide its runs. Reviews also expire on their own within minutes.
   */
  async function endStaleSession(stale: WalletSession, open: RouterRecord | null) {
    let target = open && open.owner === stale.account ? open : null;
    for (const net of RESUME) {
      if (target) break;
      const pointer = readPointer(net);
      if (pointer?.owner !== stale.account) continue;
      const result = await routerStatus(net, pointer.id).catch(() => null);
      if (result?.ok && networkOfRecord(result.value) === net && result.value.owner === stale.account) target = result.value;
    }
    const targetNetwork = target && networkOfRecord(target);
    if (target && targetNetwork && target.phase === 'AUTHORIZED' && !target.attempts.some(a => ACTIVE.includes(a.state)))
      await routerInvalidate(targetNetwork, target.id, 'WALLET_CHANGED').catch(() => undefined);
    // The browser holds one session per ecosystem: the wallet now connected may have proven itself meanwhile. Only the previous account's session is ended, which
    // the server compares again in the same request; the sign-in another wallet is in the middle of is left alone.
    const held = await walletSessionStatus().then(value => ({ value }), () => null);
    if (!held?.value || held.value.account === stale.account) { await walletSignOut(stale.account).catch(() => undefined); sessionEnded('eip155'); }
    if (latestSession.current && latestSession.current.account !== stale.account) return;
    waiting.current = null; latestSession.current = null; setSession(null); setRecord(null); setRecovered(false); setRuns([]); setExecutionEnabled(false);
    setNotice('ROUTER_WALLET_ACCOUNT_CHANGED');
  }
  /**
   * FLOFI-PRODUCT-FIX-013 (P01): a valid session whose own wallet has not announced itself yet, while another extension is read in its place. It is neither used
   * nor ended: it is resumed when its account is the connected one (or its own wallet arrives locked), and ended when the person's own wallet, or one they
   * choose, shows another account. Another part of the page may have replaced it meanwhile, so the server is asked again first (`settleHeld`).
   */
  const waiting = useRef<WalletSession | null>(null), met = useRef<string | null>(null);
  function holdSession(current: WalletSession) {
    waiting.current = current; latestSession.current = null;
    setSession(null); setRecord(null); setRecovered(false); setRuns([]); setExecutionEnabled(false);
  }
  async function settleHeld(held: WalletSession, account: string | null) {
    const now = await walletSessionStatus().catch(() => undefined);
    // Unread, or the wallet or the session changed meanwhile: whatever changed it decides.
    if (now === undefined || waiting.current !== held || latestSession.current || latestWallet.current.account !== account) return;
    if (now?.account !== held.account) { waiting.current = null; return; }
    if (account !== null && account !== held.account) { await endStaleSession(held, null); return; }
    if (account) met.current = held.account;
    waiting.current = null; latestSession.current = now; setSession(now); await resume(now);
  }
  useEffect(() => {
    let mounted = true;
    // P06: every network's mode in one server action (13 sequential actions before), shared by every mount of this page.
    void routerModes().then(modes => { if (mounted) setAvailability(value => ({ ...value, ...Object.fromEntries(Object.entries(modes).map(([net, mode]) => [net, mode !== 'off'])) })); })
      .catch(() => undefined).then(() => { if (mounted) setAvailabilityKnown(true); });
    sharedWalletSession().then(async current => {
      if (!mounted) return;
      setSessionReady(true);
      // MASTER-003 (P13): this read runs beside a sign-in made meanwhile, no longer before it: the session that one opened is the newer answer.
      if (!current || latestSession.current) return;
      // Passive (no prompt): a wallet now on another account never resumes the stored session's runs.
      const connected = await wallet.session();
      if (!mounted || latestSession.current) return;
      if (connected && connected.account !== current.account) {
        if (!standInEvmProvider()) { await endStaleSession(current, null); return; }
        // Its own wallet may have answered while the other one was read.
        if (latestWallet.current.account !== current.account) { holdSession(current); return; }
      }
      if (connected) met.current = current.account;
      latestSession.current = current; setSession(current);
      await resume(current);
    }).catch(() => { if (mounted) setSessionReady(true); });
    return () => { mounted = false; };
  }, []);
  const available = availability[network];
  useEffect(() => {
    let mounted = true;
    setExecutionEnabled(false);
    if (available) probeOnce(`router:info:${network}`, () => routerInfo(network), okResult).then(info => { if (mounted && info.ok) setExecutionEnabled(info.value.executionEnabled); }).catch(() => undefined);
    if (session) void refreshRuns(network);
    return () => { mounted = false; };
  }, [available, network, session?.account]);
  useEffect(() => {
    // With a request in flight the server keeps the authorization as it is: asking again on each answer would never end.
    if (record && recordNetwork && retired && record.phase === 'AUTHORIZED' && !record.attempts.some(a => ACTIVE.includes(a.state)))
      routerInvalidate(recordNetwork, record.id).then(r => {
        if (r.ok && visibleRun.current === record.id) accept(r.value, recordNetwork);
      }).catch(() => { if (visibleRun.current === record.id) setError('ROUTER_AUTHORIZATION_INVALIDATION_FAILED'); });
  }, [record, recordNetwork, retired]);
  // A different connected account ends the previous account's session and clears its unused authorization (fail closed).
  useEffect(() => {
    const current = latestSession.current, held = waiting.current;
    if (!current) { if (held && (wallet.account === held.account || !standInEvmProvider())) void settleHeld(held, wallet.account); return; }
    if (!wallet.account) return;
    if (wallet.account === current.account) { met.current = current.account; return; }
    // Never seen connected in this page: its own wallet may still announce itself.
    if (met.current !== current.account && standInEvmProvider()) { holdSession(current); return; }
    void endStaleSession(current, record);
    // `wallet.provider`: choosing the wallet read meanwhile changes who chose it, not its account.
  }, [wallet.account, wallet.provider, session?.account]);
  async function operation(action: () => Promise<void>) {
    if (busyRef.current) return; const epoch = ++operationEpoch.current; busyRef.current = true; setBusy(true); setError(null);
    // BUILD-FLOFI-MAINNET-EXEC-002 (review P1): a refusal that was re-quoted in place is not an error of the run: its fresh Review is valid and
    // authorizable. The store keeps no error for it (an error would block that Review); `requoted` carries the original reason and the changes.
    try { await action(); } catch (cause) { if (operationEpoch.current !== epoch) return; const code = cause instanceof Error ? cause.message : 'ROUTER_OPERATION_FAILED';
      // A session the server says has ended is not kept here, as in the universal store: the next press would never ask for another.
      if (/^WALLET_SESSION_(?:REQUIRED|EXPIRED|INVALID)$/.test(code)) { latestSession.current = null; setSession(null); }
      setError(REQUOTED_IN_PLACE.test(code) ? null : code); } finally { if (operationEpoch.current === epoch) { busyRef.current = false; setBusy(false); } }
  }
  async function ownerSession(interactive = true) {
    let current = await wallet.session(); if (!current && interactive) current = await wallet.connect();
    if (!current) throw new Error('ROUTER_WALLET_REQUIRED');
    return current;
  }
  /** One EIP-4361 `personal_sign` request; the server verifies the signer and sets the HttpOnly session. No transaction. */
  async function establishSession(interactive = true): Promise<WalletSession> {
    const connected = await ownerSession(interactive);
    // A session past its end is no session: the server would refuse it, and this page would never ask for another.
    if (latestSession.current?.account === connected.account && !(Date.parse(latestSession.current.expiresAt) <= Date.now())) return latestSession.current;
    // BUILD-SOLANA-TRANSFER-UX-001: a sign-in this browser already completed for the same connected account (the approval proof just before
    // FloFi prepares the proposal's simulation) is adopted, as at mount, instead of asking the wallet to sign again. The server verified it.
    const existing = await sessionBeforeSignIn(walletSessionStatus);
    if (existing && existing.account === connected.account) { waiting.current = null; setSession(existing); latestSession.current = existing; setNotice(null); return existing; }
    // BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001: a simulation FloFi starts by itself never asks for a sign-in (the inline error instead).
    if (!interactive) throw new Error('WALLET_SESSION_REQUIRED');
    const provider = injected(); if (!provider) throw new Error('ROUTER_WALLET_REQUIRED');
    // The person signs in with another wallet than the one whose session waits: that session ends as on any change of account.
    if (existing && waiting.current?.account === existing.account) await endStaleSession(existing, null);
    const { message } = unwrap(await walletSignInChallenge(connected.account, Number.parseInt(connected.chainId, 16)));
    const signature = await provider.request({ method: 'personal_sign', params: [utf8Hex(message), connected.account] });
    if (typeof signature !== 'string') throw new Error('WALLET_SIGNATURE_INVALID');
    const established = unwrap(await walletSignIn(connected.account, Number.parseInt(connected.chainId, 16), signature));
    waiting.current = null; setSession(established); latestSession.current = established; setNotice(null); announceProof('eip155', established.account);
    return established;
  }
  async function signIn() { await operation(async () => {
    const established = await establishSession();
    if (!record) await resume(established);
    await refreshRuns();
  }); }
  async function signOut() { await operation(async () => {
    await walletSignOut(); sessionEnded('eip155'); waiting.current = null; latestSession.current = null; setSession(null); setRecord(null); setRecovered(false); setRuns([]);
  }); }
  async function open(runId: string) { await operation(async () => {
    if (!latestSession.current) throw new Error('WALLET_SESSION_REQUIRED');
    const found = unwrap(await routerStatus(network, runId));
    if (!accept(found, network)) throw new Error('ROUTER_PAIR_UNSUPPORTED');
    setRecovered(true);
  }); }
  async function loadRuns() { await operation(async () => { await refreshRuns(); }); }
  useEffect(() => {
    if (!recovered || !record || !retired || record.owner !== session?.account || record.owner !== wallet.account ||
        !matchesCertifiedBridge(workflow, record.workflow)) return;
    selectBridgeRuntime(workflow, record.workflow);
  }, [recovered, record, retired, session?.account, wallet.account, workflow, selectBridgeRuntime]);
  async function adoptBridge(snapshot: SemanticWorkflow, prepared: RouterRecord, signedIn: WalletSession) {
    // BUILD-FLOFI-EXECUTION-CONSISTENCY-001: a saved bridge still being read back decides first: the same bridge may be in flight.
    await resuming.current;
    const route = routerNetworkOf(prepared.workflow), record = visibleRecord.current;
    if (record && record.owner === signedIn.account && (record.authorization || record.attempts.length) &&
        matchesCertifiedBridge(snapshot, record.workflow)) throw new Error('UNIVERSAL_SUBMISSION_UNKNOWN_OBSERVE_EXISTING');
    if (!route || !matchesCertifiedBridge(snapshot, prepared.workflow) || busyRef.current || latest.current !== snapshot || prepared.phase !== 'PREPARED' || prepared.attempts.length ||
        prepared.authorization || prepared.owner !== signedIn.account || latestWallet.current.account !== signedIn.account ||
        networkOfRecord(prepared) !== route) throw new Error('UNIVERSAL_WALLET_CHANGED_REVIEW_REQUIRED');
    latestSession.current = signedIn;
    setSession(signedIn);
    setError(null);
    setRecovered(false);
    // The earlier bridge may still be open in the wallet: its late refusal is no longer this page's.
    operationEpoch.current++;
    accept(prepared, route);
    selectBridgeRuntime(snapshot, prepared.workflow);
  }
  async function simulate(options: SimulateOptions = {}) { await operation(async () => {
    // HOTFIX-WORKFLOW-CONCURRENCY-001: a pending transaction never blocks a new, separate simulation; the earlier run keeps being observed
    // server-side and stays listed in Dashboard.
    const snapshot = latest.current, route = routerNetworkOf(snapshot);
    if (!route) throw new Error('ROUTER_PAIR_UNSUPPORTED');
    const owner = await establishSession(options.interactive !== false);
    if (latest.current !== snapshot) return;
    const result = await routerSimulate(route, snapshot, owner.account);
    if (latest.current !== snapshot || latestSession.current?.account !== owner.account) return;
    const value = unwrap(result);
    if (!accept(value, route)) throw new Error('ROUTER_PAIR_UNSUPPORTED');
    setRecovered(false); void refreshRuns(route);
  }); }
  async function refresh() { await operation(async () => {
    if (!record || !recordNetwork) throw new Error('ROUTER_RUN_MISSING');
    accept(unwrap(await routerRefresh(recordNetwork, record.id)), recordNetwork);
  }); }
  async function review() { await operation(async () => {
    if (!record || !recordNetwork || retired) throw new Error('ROUTER_SIMULATION_REQUIRED');
    if (!accept(unwrap(await routerReview(recordNetwork, record.id, record.review.commitment, record.workflow)), recordNetwork)) return;
    // The owner authorized the re-quoted Review: what changed since the earlier one is no longer news.
    setRequoted(null);
  }); }
  async function observe() { await operation(async () => {
    if (!record || !recordNetwork) throw new Error('ROUTER_RUN_MISSING');
    await deliverWalletResults(record.owner);
    accept(unwrap(await routerObserve(recordNetwork, record.id)), recordNetwork); void refreshRuns(recordNetwork);
  }); }
  async function switchNetwork() { await operation(async () => {
    if (!activeNetwork) throw new Error('ROUTER_PAIR_UNSUPPORTED');
    await wallet.switchTo(ROUTER_NETWORK_OPTIONS[activeNetwork].profile.source.chainHex as Parameters<typeof wallet.switchTo>[0]);
  }); }
  /** One Execute click = one exact wallet request (the exact approval, or the bridge deposit). */
  async function execute() { await operation(async () => {
    if (!record || !recordNetwork || retired || visibleRun.current !== record.id || record.phase !== 'AUTHORIZED' || record.authorization !== record.review.commitment) throw new Error('ROUTER_REVIEW_REQUIRED');
    const net = recordNetwork, source = ROUTER_NETWORK_OPTIONS[net].profile.source.chainHex;
    const current = await ownerSession();
    if (current.chainId !== source) throw new Error('ROUTER_WRONG_CHAIN');
    if (current.account !== record.owner || latestSession.current?.account !== record.owner) throw new Error('ROUTER_WRONG_OWNER');
    const provider = injected(); if (!provider) throw new Error('ROUTER_WALLET_REQUIRED');
    const snapshot = record.workflow, editing = latest.current, id = record.id;
    const diagnostic: RouterWalletDiagnostic = { invoked: false, calls: [], code: 'ROUTER_WALLET_PREFLIGHT' };
    const request = async (method: string, params: unknown[] = []) => {
      const call: RouterWalletDiagnostic['calls'][number] = { method, ...method === 'eth_sendTransaction' ? { submission: true } : {} }; diagnostic.calls.push(call);
      try { const result = await provider.request({ method, ...params.length ? { params } : {} }); call.result = typeof result === 'string' ? result.slice(0, 200) : null; return result; }
      catch (cause) { call.error = errorValue(cause); throw cause; }
    };
    // Read-only session checks before and after the durable preparation; any change fails closed.
    const validateSession = async (nonce: string | null) => {
      const accounts = await request('eth_accounts'), chain = await request('eth_chainId');
      if (latest.current !== editing) throw new Error('ROUTER_SEMANTIC_REVISION_CHANGED');
      if (injected() !== provider) throw new Error('ROUTER_WALLET_PROVIDER_CHANGED');
      if (!Array.isArray(accounts) || typeof accounts[0] !== 'string' || accounts[0].toLowerCase() !== record.owner) throw new Error('ROUTER_WRONG_OWNER');
      if (typeof chain !== 'string' || chain.toLowerCase() !== source) throw new Error('ROUTER_WRONG_CHAIN');
      // BUILD-P0-MAINNET-EXECUTION-RELIABILITY: the wallet's pending count must equal the reviewed nonce; a lagging wallet view is re-read (bounded).
      if (nonce !== null) {
        const evidence = await observeWalletNonce({ reviewed: BigInt(nonce), read: () => request('eth_getTransactionCount', [record.owner, 'pending']), stillCurrent: async () => {
          if (latest.current !== editing) throw new Error('ROUTER_SEMANTIC_REVISION_CHANGED');
          if (injected() !== provider) throw new Error('ROUTER_WALLET_PROVIDER_CHANGED');
          // The owner and network are read again from the wallet before every re-read (wallet-execution review).
          const accounts = await request('eth_accounts'), chain = await request('eth_chainId');
          if (!Array.isArray(accounts) || typeof accounts[0] !== 'string' || accounts[0].toLowerCase() !== record.owner) throw new Error('ROUTER_WRONG_OWNER');
          if (typeof chain !== 'string' || chain.toLowerCase() !== source) throw new Error('ROUTER_WRONG_CHAIN');
        } });
        const refusal = walletNonceRefusal('ROUTER', evidence, 'RESPONSE_INVALID'); if (refusal) throw new Error(refusal);
      }
    };
    const acceptCurrent = (value: RouterRecord) => { if (visibleRun.current === id && value.id === id) accept(value, net); };
    let prepared = false, attemptId = '';
    try {
      await validateSession(null);
      assertFloFiReviewTime(provider, record.review.expiresAt, record.review.deadlines.quoteExpiresAt);
      const begun = unwrap(await routerBegin(net, id, current.account, snapshot)); acceptCurrent(begun.record); prepared = true; attemptId = begun.attempt.attemptId; diagnostic.attemptId = attemptId;
      const tx = { ...begun.transaction, nonce: '0x' + BigInt(begun.attempt.nonce).toString(16) };
      if (begun.attempt.reviewCommitment !== record.review.commitment || tx.from !== record.owner || tx.chainId !== source || tx.value !== '0x0' ||
          !record.review.calls.some(c => c.to === tx.to && c.data === tx.data)) throw new Error('ROUTER_TRANSACTION_ARTIFACT_CHANGED');
      await validateSession(begun.attempt.nonce);
      acceptCurrent(unwrap(await routerHandoff(net, id)));
      if (latestWallet.current.account !== current.account || latestWallet.current.chainId !== current.chainId) throw new Error('ROUTER_WRONG_OWNER');
      // The last check before the wallet: an edit during the hand-off stops the request here, and the attempt is concluded unsent below.
      if (latest.current !== editing || visibleRun.current !== id) throw new Error('ROUTER_SEMANTIC_REVISION_CHANGED');
      // The sole submission point, reachable only from the owner's Execute click. The wallet assigns the reviewed nonce.
      setSigning(true); diagnostic.invoked = true;
      let hash: unknown;
      busyRef.current = false; setBusy(false);
      // P05: FloFi Wallet signs only for the reviewed run it is told about (no effect on any other wallet); the testnet route has no binding.
      bindFloFiSigning(provider, routerSigningContext(id, net));
      try { hash = await watchWalletResponse(provider, () => request('eth_sendTransaction', [tx]), () => {
        setSigning(false);
        void routerReport(net, id, { kind: 'UNKNOWN', attemptId }).then(r => { if (r.ok) acceptCurrent(r.value); }).catch(() => undefined);
      }); } finally { setSigning(false); }
      if (typeof hash !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(hash)) throw new Error('ROUTER_SUBMISSION_UNKNOWN');
      rememberWalletReport(walletResultStorage(), { runId: id, attemptId, owner: record.owner, network: net, kind: 'HASH', hash: hash.toLowerCase() });
      try { if (visibleRun.current === id) window.localStorage.setItem(KEY[net], JSON.stringify({ id, owner: record.owner, attemptId, hash: hash.toLowerCase() })); } catch { /* Reported to the server next. */ }
      const reported = unwrap(await routerReport(net, id, { kind: 'HASH', hash: hash.toLowerCase(), attemptId }));
      acceptCurrent(reported);
      if (walletReportRecorded(reported, { attemptId, kind: 'HASH', hash: hash.toLowerCase() })) forgetWalletReport(walletResultStorage(), attemptId);
    } catch (cause) {
      const send = diagnostic.calls.find(c => c.submission), sendError = send?.error as { code?: unknown } | undefined;
      const refused = Boolean(send) && send!.result === undefined && typeof sendError?.code === 'number' && REFUSALS.includes(sendError.code);
      if (refused) diagnostic.rejectionCode = sendError!.code as number;
      diagnostic.code = refused ? sendError!.code === 4001 ? 'ROUTER_REJECTED' : sendError!.code === 4100 ? 'ROUTER_WALLET_UNAUTHORIZED' : 'ROUTER_WALLET_METHOD_UNSUPPORTED' : !diagnostic.invoked ? (cause instanceof Error && /^ROUTER_[A-Z0-9_]+$/.test(cause.message) ? cause.message : 'ROUTER_RPC_ERROR_BEFORE_WALLET_SUBMISSION') : 'ROUTER_SUBMISSION_UNKNOWN';
      if (refused) rememberWalletReport(walletResultStorage(), { runId: id, attemptId, owner: record.owner, network: net, kind: 'REJECTED', code: diagnostic.code, rejectionCode: diagnostic.rejectionCode! });
      // BUILD-FLOFI-MAINNET-EXEC-002: nothing was sent and the reviewed quote no longer stands (refused at begin, or at the wallet hand-off). The
      // same run is re-quoted at once (fresh quote, simulation and Review, same workflow); only the material values that moved are shown, and the
      // owner authorizes the new Review again.
      // Review round 3: while it re-quotes in place, the store shows no interim record (its cancelled attempt would read "needs attention" for
      // the seconds the fresh quote takes): only the refreshed run, or, when no re-quote happens, the latest record it read.
      const requoteInPlace = async (code: string, interim: RouterRecord | null = null) => {
        if (!REQUOTE_IN_PLACE.test(code)) { if (interim) acceptCurrent(interim); return; }
        // A status or refresh call that throws (transport) still shows the latest record read, never the attempt as still being prepared.
        const latestRun = await routerStatus(net, id).catch(cause => { if (interim) acceptCurrent(interim); throw cause; });
        const fallback = () => { const value = latestRun.ok ? latestRun.value : interim; if (value) acceptCurrent(value); };
        if (!latestRun.ok || !requotableInPlace(latestRun.value)) { fallback(); return; }
        const refreshed = await routerRefresh(net, id).catch(cause => { fallback(); throw cause; });
        if (!refreshed.ok) { fallback(); return; }
        acceptCurrent(refreshed.value);
        setRequoted({ code, runId: id, changes: bridgeReviewChanges(record.review, refreshed.value.review) });
        throw new Error('ROUTER_REQUOTED_REVIEW_REQUIRED', { cause });
      };
      if (prepared && (!diagnostic.invoked || refused)) {
        const failure = await routerWalletFailure(net, id, diagnostic); if (failure.ok) forgetWalletReport(walletResultStorage(), attemptId);
        // Review P2: a refusal at the hand-off (the wallet was never asked) is re-quoted in place too, exactly as one at begin.
        if (!diagnostic.invoked) await requoteInPlace(diagnostic.code, failure.ok ? failure.value : null);
        else if (failure.ok) acceptCurrent(failure.value);
        throw new Error(floFiRefusalCode(cause) ?? diagnostic.code, { cause });
      }
      if (diagnostic.invoked) {
        // The request may have reached the network: never resend, only observe.
        const report = await routerReport(net, id, { kind: 'UNKNOWN', code: diagnostic.code, attemptId }); if (report.ok) acceptCurrent(report.value);
        throw new Error('ROUTER_SUBMISSION_UNKNOWN_OBSERVE_EXISTING', { cause });
      }
      if (cause instanceof Error) await requoteInPlace(cause.message);
      throw cause;
    }
    // BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P11): the shared schedule, which outlasts a read that did not answer. It stops once the request itself has a final
    // result (the bridge then settles through the durable record below), when another run is shown or when the page unmounts.
    const read = async () => {
      const observed = await routerObserve(net, id); if (!observed.ok) throw new Error(observed.code);
      acceptCurrent(observed.value);
      return observed.value;
    }, shown = () => mountedRef.current && visibleRun.current === id;
    following.current++;
    const followed = await observeUntilSettled(read, value => value.verdict !== 'PENDING' || !SETTLING_ATTEMPT_STATES.includes(value.attempts.at(-1)?.state ?? ''),
    { active: shown, timeoutMs: OBSERVATION_TIMEOUT_MS, transient: observationTransient }).catch(() => undefined).finally(() => { following.current--; });
    if (stepWaits && followed?.settled && followed.value?.verdict === 'PENDING' && !followed.value.credit && followed.value.attempts.at(-1)?.state === 'CONFIRMED' && shown()) {
      following.current++;
      void followDelivery(read, shown).finally(() => { following.current--; });
    }
    void refreshRuns(net);
  }); }
  // BUILD-FLOFI-EXECUTION-UX-RELIABILITY-001 (EXEC-02): a settling run follows the worker's reconciliation from its durable record (no chain read).
  useSettlementSync({ record, busy: () => busyRef.current || following.current > 0, epoch: () => operationEpoch.current, visible: () => visibleRun.current,
    read: async shown => {
      const route = networkOfRecord(shown);
      if (!route) return null;
      const result = await routerStatus(route, shown.id);
      return result.ok && networkOfRecord(result.value) !== route ? null : result;
    }, accept });
  return <Context.Provider value={{ network, available, availability, availabilityKnown, executionEnabled, record, busy, signing, error, retired, recovered, session, sessionReady, runs, notice,
    requoted: requoted && requoted.runId === record?.id ? requoted : null,
    adoptBridge, simulate, refresh, review, execute, observe, switchNetwork, signIn, signOut, open, loadRuns }}>
    {signing && <p role="status">{tr('Open your wallet to approve or reject. You can navigate and check status while waiting.')}</p>}
    <div data-router-wallet-pending={signing ? 'true' : undefined}>{children}</div></Context.Provider>;
}
export function useRouter() { const value = useContext(Context); if (!value) throw new Error('ROUTER_PROVIDER_MISSING'); return value; }
