// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { ConversationBindingContext } from './conversation-binding';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { publicBegin, publicBeginGasless, publicObserve, publicPrepare, publicRefresh, publicReport, publicReportGasless, publicReview,
  publicStatus, publicSubmitGasless } from '../app/public-testnet-action';
import { gaslessRequestMatches, signGaslessTypedData } from '../wallet/zeroex-gasless-signing';
import type { EvmProvider } from '../wallet/evm-discovery';
import type { PublicRun } from '../server/public-testnet-service';
import { swapWalletRequestMatches, ownerBoundSwapReview, reviewContinuesToSwap, swapProfile } from '../domain/public-testnet-swap';
import { injected, useBuild009Wallet } from './build009-wallet-store';
import { checkFundedBridge } from '../domain/bridge-estimate';
import { useWorkflow } from './workflow-store';
import { watchWalletResponse } from './wallet-request-lifecycle';
import { assertFloFiReviewTime, bindFloFiSigning, usesFloFiWallet } from '../wallet/flofi-wallet-channel';
import { floFiWalletMessage, PRE_SIGNATURE_CODES, signingContextOf } from '../wallet/flofi-signing';
import { OBSERVATION_TIMEOUT_MS, observationTransient, observeUntilSettled } from '../domain/observation-schedule';
import { useDurableRecordSync } from './settlement-sync';
import { gaslessUnsettled } from '../domain/gas-payment';
import { isPristineDraft } from '../domain/initial-workflow';
import { canonicalContent } from '../domain/step-content';
import { createJourney, reportJourney, type Journey } from '../domain/journey-metrics';
import { editorStorage, readPersistedEditor } from '../domain/editor-persistence';
import { deploymentCapability } from './capability-snapshot';

const KEY = 'gryloo:public-testnet-execution-id';
/**
 * BUILD-SOLANA-MAINNET-001 (requirement E): this browser tab's own run (sessionStorage survives a reload of the tab, not a new visit). A new visit
 * starts with an empty Canvas; only an execution that still needs the owner (in progress or uncertain) is brought back to continue or observe.
 */
const TAB_KEY = KEY + ':tab';
const markTab = (id: string) => { try { sessionStorage.setItem(TAB_KEY, id); } catch { /* the tab marker is a convenience only */ } };
const tabRun = () => { try { return sessionStorage.getItem(TAB_KEY); } catch { return null; } };
/** An execution the owner must still continue or observe: no settled outcome yet, and an attempt that was prepared, sent or confirmed. */
export const publicRunInProgress = (run: Pick<PublicRun, 'outcome' | 'attempts'> & Partial<Pick<PublicRun, 'gasless'>>) =>
  !run.outcome && (run.attempts.some(attempt => ['PREPARED', 'HASH', 'PENDING', 'UNKNOWN', 'CONFIRMED'].includes(attempt.state)) ||
    // BUILD-FLOFI-GAS-ABSTRACTION-MULTICHAIN-003: a 0x Gasless trade relayed (or possibly relayed) to 0x, or a failure not yet final.
    (run.gasless ?? []).some(gaslessUnsettled));
/**
 * BUILD-FLOFI-PRODUCT-FIX-013 (KAN-145): a run that got no further than its confirmed approval. Nothing of it is in flight and no swap was ever requested, so it
 * concerns only the workflow it was made for: the Canvas of another purchase neither shows it as its execution nor continues it.
 */
export const publicRunApprovedOnly = (run: Pick<PublicRun, 'outcome' | 'divergence' | 'attempts'> & Partial<Pick<PublicRun, 'gasless'>>) =>
  !run.outcome && !run.divergence && !run.gasless?.length && run.attempts.at(-1)?.state === 'CONFIRMED' &&
  run.attempts.every(attempt => attempt.step === 'approval' && !['PREPARED', 'HASH', 'PENDING', 'UNKNOWN'].includes(attempt.state));
/**
 * A gasless run the page stops following: settled (an outcome or a divergence), or whose latest attempt can no longer settle. Review CH2: a
 * FAILED attempt that is not final (0x said "failed" before the signed deadline) is still followed until the server makes it final.
 */
const gaslessSettled = (run: PublicRun) => Boolean(run.divergence || run.outcome) || !gaslessUnsettled(run.gasless?.at(-1));
/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P11): whether following the run's latest request can stop. A swap whose receipt confirmed is not finished: FloFi
 * still records what it spent and received (until then an owner-bound network's card reads "in progress"). The follow used to stop there, and was never
 * resumed after a reload, so a swap the worker then reconciled, and Telegram reported, stayed as it was on the page. A confirmed approval does end its own
 * follow: the swap after it is a separate wallet request the owner starts. MASTER-003 P06: where the Review binds the owner's requests, only once that approval was
 * read back on chain too, because the swap waits for it.
 */
export const publicFollowSettled = (run: PublicRun): boolean => {
  const last = run.attempts.at(-1);
  return gaslessSettled(run) && (Boolean(run.divergence || run.outcome) || !last || !(['HASH', 'PENDING'].includes(last.state) ||
    last.state === 'CONFIRMED' && (last.step === 'swap' || Boolean(run.quote.ownerReview) && last.nativeAfter === null)));
};
/**
 * Whether the durable record can still change without a new wallet request: the worker keeps observing the submitted ones (`swapNeedsObservation` in
 * backend/flows.ts), and a request whose hash the record does not have yet gets it from this browser, another tab or FloFi's own broadcast.
 */
export const publicSyncDue = (run: PublicRun): boolean => !publicFollowSettled(run)
  || !run.divergence && !run.outcome && ['PREPARED', 'UNKNOWN'].includes(run.attempts.at(-1)?.state ?? '');
/** The hash the wallet gave this browser for the run's latest request, when the record shown or read does not have it yet. */
export function savedPublicHash(run: PublicRun): string | null {
  const last = run.attempts.at(-1);
  if (!last || !['PREPARED', 'UNKNOWN'].includes(last.state)) return null;
  try { const hash = localStorage.getItem(KEY + ':' + last.attemptId); return hash && /^0x[0-9a-f]{64}$/.test(hash) ? hash : null; } catch { return null; }
}
/**
 * The durable record, after recording a saved hash it lacks (the answer of its first report was lost: the tab was suspended, the network dropped). It reads
 * and records what the wallet already returned; nothing is signed or sent, and the record accepts the same hash twice.
 */
async function recordedRun(id: string) {
  const result = await publicStatus(id), hash = result.ok ? savedPublicHash(result.value) : null;
  if (!result.ok || !hash) return result;
  const reported = await publicReport(id, result.value.attempts.at(-1)!.attemptId, { kind: 'HASH', txHash: hash });
  return reported.ok ? reported : result;
}
const REQUEST_RANK: Readonly<Record<string, number>> = { PREPARED: 0, UNKNOWN: 1, HASH: 2, PENDING: 2 };
/** Whether `incoming` is an older record of the run already shown (an answer that arrived late): it never replaces the newer one. */
export function publicRunRegresses(shown: PublicRun, incoming: PublicRun): boolean {
  if (shown.outcome && !incoming.outcome || shown.divergence && !incoming.divergence) return true;
  if (incoming.attempts.length !== shown.attempts.length) return incoming.attempts.length < shown.attempts.length;
  const rank = (run: PublicRun) => { const last = run.attempts.at(-1); return last ? REQUEST_RANK[last.state] ?? 3 : -1; };
  return rank(incoming) < rank(shown) || (incoming.gasless?.length ?? 0) < (shown.gasless?.length ?? 0);
}
const sameWorkflow = (a: unknown, b: unknown) => { try { return JSON.stringify(a) === JSON.stringify(b); } catch { return false; } };
type Store = { readonly available: boolean;
  /** BUILD-BASE-001: whether this instance serves a catalog network's mainnet swaps (live or the MOCKED loopback harness). */
  readonly catalogAvailable: (chain: string) => boolean;
  /** BUILD-FLOFI-CHAT-E2E-FIX-002: whether this instance serves swaps on `chain` at all (a catalog network, or a test-network pair). */
  readonly chainAvailable: (chain: string) => boolean;
  /** BUILD-FLOFI-CHAT-E2E-FIX-002: false until this instance's availability answered (until then "not available" is not yet known). */
  readonly availabilityKnown: boolean;
  readonly run: PublicRun | null; readonly recoveryOnly: boolean;
  readonly retired: boolean; readonly busy: string | null; readonly signing: boolean; readonly error: string | null;
  /** BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001: a submitted swap is being followed by itself (read-only); no manual check is offered meanwhile. */
  readonly following?: boolean;
  /**
   * MASTER-003 P06: why the swap of the run shown did not start under the Review accepted for its approval, which covered both. It has a new Review of its own, because
   * that one expired or something it bound changed; or it only has to wait and that one stands. Nothing was asked of the wallet. No error is kept for it (an error would
   * block the Review).
   */
  readonly requoted?: { readonly code: string; readonly runId: string } | null;
  simulate(): void; review(): void; execute(): void; /** Read-only. Rejects when the state could not be read: that is no failure of the request, whose own error stays as it was. */ observe(): Promise<void>; switchNetwork(): void };
const Context = createContext<Store | null>(null);
function unwrap<T>(result: { ok: true; value: T } | { ok: false; code: string }): T {
  if (!result.ok) throw new Error(result.code);
  return result.value;
}
/**
 * BUILD-FLOFI-E2E-RELIABILITY-001: the store keeps the runtime's CODE (as every other runtime store does), never its English sentence. The chat
 * and the Simulate/Review projections classify codes (`simulationError`, `QUOTE_MOVED`); a sentence matched none of them, so every Base swap
 * refusal — QUOTE_CHANGED_REVIEW_REQUIRED included — reached the owner as "FloFi could not complete this simulation". Unclassified causes keep a
 * stable code of their own.
 */
/** The refusals after which the server saved the swap's fresh quote for a new Review (`begin`). */
const RENEWED_REVIEW: readonly string[] = ['QUOTE_EXPIRED_REVIEW_REQUIRED', 'QUOTE_CHANGED_REVIEW_REQUIRED', 'OWNER_STATE_CHANGED_REVIEW_REQUIRED', 'SWAP_FEES_CHANGED_REVIEW_REQUIRED'];
export function publicSwapErrorCode(error: unknown): string {
  const code = error instanceof Error ? error.message : '';
  return /^[A-Z][A-Z0-9_]{2,80}$/.test(code) ? code : 'PUBLIC_OPERATION_FAILED';
}
/** The engineering panel's own sentence for a public swap code (the chat and Review surfaces use `simulationError`). */
export function publicSwapMessage(code: string): string {
  return message(new Error(code));
}
function message(error: unknown): string {
  const code = error instanceof Error ? error.message : '';
  const floFi = code.startsWith('FLOFI_WALLET_') ? floFiWalletMessage(code) : null;
  if (floFi) return floFi;
  const messages: Record<string, string> = {
    // BUILD-FLOFI-EXECUTION-PERFORMANCE-001: the wallet states the swap raises itself, in words instead of their codes.
    WALLET_AUTHORIZATION_REJECTED: 'You declined the request in your wallet. It was not signed or sent.',
    WRONG_WALLET_CHAIN: 'Your wallet is on another network. Switch it to the network of this swap, then authorize again. Nothing was sent.',
    SUBMISSION_RESULT_UNKNOWN: 'Your wallet did not confirm whether it sent the transaction. FloFi keeps checking the network; do not send it again.',
    // The attempt is recorded as unresolved (Simulate stays closed until it is), so this names what happened, not a step the page cannot offer.
    TRANSACTION_ARTIFACT_CHANGED: 'The transaction to sign did not match the reviewed one, so FloFi stopped before asking your wallet. Nothing was signed.',
    PUBLIC_RECORDING_OFF: 'Public testnet recording is not enabled on this app instance.',
    ROBINHOOD_MAINNET_NOT_ENABLED: 'Robinhood Chain is not enabled on this app instance.',
    BASE_MAINNET_NOT_ENABLED: 'Base mainnet is not enabled on this app instance.', BASE_STORAGE_NOT_CONFIGURED: 'Base mainnet is not enabled on this app instance.',
    BASE_TOKEN_LIST_UNAVAILABLE: 'The Base token list is unavailable. Try again later.',
    AVALANCHE_MAINNET_NOT_ENABLED: 'Avalanche is not enabled on this app instance.',
    AVALANCHE_STORAGE_NOT_CONFIGURED: 'Avalanche execution storage is not configured on this app instance.',
    AVALANCHE_TOKEN_LIST_UNAVAILABLE: 'The Avalanche token list is unavailable. Try again later.',
    ETHEREUM_MAINNET_NOT_ENABLED: 'Ethereum Mainnet is not enabled on this app instance.',
    ETHEREUM_STORAGE_NOT_CONFIGURED: 'Ethereum Mainnet execution storage is not configured on this app instance.',
    ETHEREUM_TOKEN_LIST_UNAVAILABLE: 'The Ethereum token list is unavailable. Try again later.',
    ASSET_CATALOG_UNAVAILABLE: 'The network\'s official asset catalog is unavailable. Try again later.',
    TOKEN_METADATA_MISMATCH: 'A token\'s decimals on chain differ from its catalog entry. Nothing was prepared.',
    TOKEN_DEPLOYMENT_MISMATCH: 'A token\'s deployment could not be verified. Nothing was prepared.',
    ROBINHOOD_STORAGE_NOT_CONFIGURED: 'Robinhood Chain is not enabled on this app instance.',
    OWNER_EXECUTION_NOT_ENABLED: 'Real-funds execution is not enabled on this app instance. Review is available; nothing was sent.',
    STOCK_REGISTRY_UNAVAILABLE: 'The official Robinhood asset registry is unavailable. Try again later.',
    STOCK_MULTIPLIER_CHANGED_REVIEW_REQUIRED: 'A corporate action changed the shares per token. Review the updated swap before executing.',
    STOCK_MULTIPLIER_CHANGE_PENDING: 'A corporate action will change the shares per token before this Review could be used. Try again after it takes effect.',
    STOCK_MULTIPLIER_MISMATCH: 'The Robinhood registry and the chain disagree on the shares per token. Nothing was prepared.',
    CATALOG_ASSET_IDENTITY_CHANGED: 'The official asset registry no longer matches this workflow\'s asset. Build it again.',
    STOCK_TOKEN_NOT_ACQUIRABLE: 'This Stock Token is not tradable now.', INSUFFICIENT_GAS_FUNDS: 'Insufficient ETH for network fees on this network.',
    SWAP_FEE_INVALID: 'The network did not return a usable fee right now. Nothing was sent; simulate again shortly.',
    APPROVAL_NOT_RECONCILED: 'The approval is confirmed. FloFi is still reading its allowance on the network before preparing the swap. Nothing new was sent; try again in a moment.',
    QUOTE_CHANGED_REVIEW_REQUIRED: 'The quote changed. Review the updated amounts before executing.',
    QUOTE_EXPIRED_REVIEW_REQUIRED: 'Quote expired. Review a fresh quote.',
    REVIEW_EXPIRED: 'Quote expired. Simulate again.', REVIEW_REQUIRED: 'Review the current swap first.',
    INSUFFICIENT_INPUT: 'Your input token balance is too low for this swap. This request was not sent.',
    PUBLIC_OPERATION_FAILED: 'This request could not be completed. Check its status before trying again.', INSUFFICIENT_TEST_ETH: 'Insufficient test ETH for network fees on this network.',
    POOL_UNUSABLE: 'The selected pool is unavailable. Try again later.', POOL_FACTORY_MISMATCH: 'The selected pool could not be verified.',
    WRONG_PROVIDER_CHAIN: 'The provider is not on the reviewed network.', PUBLIC_NETWORK_UNAVAILABLE: 'This network is not enabled on this app instance.',
    ATTEMPT_ALREADY_ACTIVE: 'A transaction is already in progress. Check its result before trying again.',
    SWAP_ALREADY_ATTEMPTED: 'This swap was already submitted. Check its result before trying again.',
    // BUILD-FIX-UX-001: owner-bound mainnet swaps keep the reviewed wallet nonce reserved for the earlier request (a deliberate safety rule).
    SWAP_NONCE_ALREADY_RESERVED: 'This wallet\'s next transaction on this network is still reserved for an earlier request, so a different one cannot be prepared yet. Nothing was sent.',
    RECONCILIATION_MISMATCH: 'The transaction needs manual review. The observed balances did not match the swap bounds.',
    // BUILD-FLOFI-WALLET-UX-EXECUTION-FIX-001: the same account-specific owner refusals as the simulation surface (simulation-presentation.ts).
    OWNER_NOT_EOA: 'This address is a smart contract wallet (for example a Safe), so it cannot sign this transaction itself. Use a standard account or a MetaMask Smart Account. Nothing was simulated or sent.',
    OWNER_DELEGATION_UNVERIFIED: 'This account is upgraded to a smart account (EIP-7702) whose code FloFi has not verified, and that code could act on funds this workflow sends to it. Use a standard account or a MetaMask Smart Account. Nothing was simulated or sent.',
  };
  return messages[code] ?? (code.startsWith('PUBLIC_') ? 'This request could not be completed. Try again.' : code || 'Could not continue. Try again.');
}
/** FloFi Wallet's own code when it refused before any signing activity existed (EIP-1193 4100 with a proven pre-signature code). */
export function floFiRefusal(error: unknown): string | null {
  const data = error && typeof error === 'object' && 'code' in error && error.code === 4100 && 'data' in error ? (error as { data?: unknown }).data : null;
  const code = data && typeof data === 'object' && 'code' in data && typeof data.code === 'string' ? data.code : null;
  return code && PRE_SIGNATURE_CODES.has(code) ? code : null;
}
export function rejected(error: unknown): boolean {
  // BUILD-FLOFI-AUTH-WALLETS-001: a FloFi Wallet refusal proven to come before any signature is a rejection too (nothing exists to observe);
  // any other 4100, and every unclear outcome, stays UNKNOWN as before.
  return !!error && typeof error === 'object' && 'code' in error && (error.code === 4001 || error.code === 'ACTION_REJECTED' || floFiRefusal(error) !== null);
}
async function calldataDigest(data: string): Promise<string> {
  const bytes = new TextEncoder().encode(data);
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return '0x' + Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
}
/** Holds a flag up for as long as `work` takes. */
async function whileHeld(flag: { current: boolean }, work: () => Promise<void>): Promise<void> { flag.current = true; try { await work(); } finally { flag.current = false; } }
export function PublicTestnetProvider({ children }: { children: ReactNode }) {
  const conversationBound = Boolean(useContext(ConversationBindingContext));
  const { state, runtimeWorkflow, restoreWorkflow, sequence } = useWorkflow();
  const wallet = useBuild009Wallet();
  const [availability, setAvailability] = useState<{ testnet: boolean; catalogs: Readonly<Record<string, boolean>>; known: boolean }>({ testnet: false, catalogs: {}, known: false });
  const [run, setRun] = useState<PublicRun | null>(null);
  const [source, setSource] = useState<SemanticWorkflow | null>(null);
  const [recoveryOnly, setRecoveryOnly] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [signingAttempt, setSigningAttempt] = useState<string | null>(null);
  const [requoted, setRequoted] = useState<Store['requoted']>(null);
  /** BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001: the run whose submitted swap is being followed by itself (read-only), if any. */
  const [followingRun, setFollowingRun] = useState<string | null>(null);
  const tracked = <T,>(id: string, follow: Promise<T>): Promise<T> => { setFollowingRun(id); return follow.finally(() => setFollowingRun(current => current === id ? null : current)); };
  const [error, setError] = useState<string | null>(null);
  // BUILD-FIX-UX-001: an earlier attempt's message (e.g. a declined wallet request) belongs to that workflow; a new one starts without it.
  const workflowId = state.workflow.workflowId;
  useEffect(() => { setError(null); }, [workflowId]);
  const busyRef = useRef(false), operationEpoch = useRef(0);
  // BUILD-FLOFI-EXECUTION-PERFORMANCE-001: the content-free timing of the current Simulate → Review → Authorize → wallet → outcome journey.
  const journeyRef = useRef<Journey | null>(null);
  const mountedRef = useRef(true);
  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);
  // BUILD-FLOFI-CHAT-E2E-FIX-002: the swap this runtime serves is the runtime workflow (the canonical workflow, or the sequence's current step).
  const workflowRef = useRef(runtimeWorkflow);
  workflowRef.current = runtimeWorkflow;
  const initialWorkflow = useRef(runtimeWorkflow);
  /** The swap shown now, read by an operation that started from an earlier render. */
  const shownRun = useRef<string | null>(null); shownRun.current = run?.quote.executionId ?? null;
  /** A newer simulation is on its way: what the wallet signs meanwhile for the run it replaces is not submitted. */
  const replacing = useRef(false);
  /** The saved swap this page is reading back: the run it brought to the page, or null. */
  const saved = useRef<Promise<PublicRun | null>>(Promise.resolve(null));
  const restoreRef = useRef(restoreWorkflow); restoreRef.current = restoreWorkflow;
  const retired = Boolean(run && (recoveryOnly || source !== runtimeWorkflow));
  // Compared whole: every workflow composed for a link or an automation has the same local id and revision, so the id never says which one it is.
  // An edit of the Canvas the approval was made on, in this visit, still says that its Review has to be made again.
  const unrelated = useMemo(() => Boolean(run && retired && publicRunApprovedOnly(run) && !isPristineDraft(runtimeWorkflow) && !sameWorkflow(run.workflow, runtimeWorkflow)
    && (recoveryOnly || run.workflow.workflowId !== runtimeWorkflow.workflowId || runtimeWorkflow.revision <= run.workflow.revision)), [run, retired, recoveryOnly, runtimeWorkflow]);
  // BUILD-RH-002: the authored (else quoted) swap's network decides which deployment gate applies (BUILD-BASE-001: each catalog network its own).
  const authoredChain = runtimeWorkflow.nodes.find(node => node.actionType === 'asset.swap.exact-input')?.chainId ?? null;
  const authoredProfile = swapProfile(authoredChain ?? run?.quote.chainId);
  const catalogAvailable = useCallback((chain: string) => availability.catalogs[chain] === true, [availability]);
  const available = authoredProfile?.kind === 'CATALOG' ? catalogAvailable(authoredProfile.chainRef) : availability.testnet;
  const chainAvailable = useCallback((chain: string) => { const profile = swapProfile(chain); return profile ? profile.kind === 'CATALOG' ? catalogAvailable(profile.chainRef) : availability.testnet : false; },
    [availability, catalogAvailable]);
  const guarded = useCallback((label: string, action: () => Promise<void>) => {
    if (busyRef.current) return;
    const epoch = ++operationEpoch.current; busyRef.current = true; setBusy(label); setError(null);
    // BUILD-FLOFI-E2E-RELIABILITY-001: a late failure of an older operation (its tail outlives its busy flag) never overwrites a newer one's.
    action().catch(cause => { if (operationEpoch.current === epoch) setError(publicSwapErrorCode(cause)); }).finally(() => { if (operationEpoch.current === epoch) { busyRef.current = false; setBusy(null); } });
  }, []);
  useEffect(() => {
    let cancelled = false;
    deploymentCapability('publicSwapAvailability').then(result => {
      if (!cancelled) setAvailability({ ...result, known: true });
    }).catch(() => { if (!cancelled) setAvailability(value => ({ ...value, known: true })); });
    const id = localStorage.getItem(KEY);
    if (id) saved.current = recordedRun(id).then(result => {
      if (cancelled || !result.ok) return null;
      const recovered = result.value;
      if (!cancelled) {
        // A finished or never-executed run stays in the Dashboard; a new visit does not put it back on the Canvas. P0 hotfix (execution
        // continuity): when the Canvas this browser remembered is exactly that run's workflow, its final result is shown again (observation only).
        if (!publicRunInProgress(recovered) && tabRun() !== id && !sameWorkflow(workflowRef.current, recovered.workflow)) return null;
        // The owner's explicit "Create new workflow" after this finished run is remembered (another, empty Editor workflow): the finished run is
        // not put back on that Canvas. A run that still needs the owner (in progress or uncertain) is always brought back.
        const remembered = conversationBound ? null : readPersistedEditor(editorStorage());
        if (!publicRunInProgress(recovered) && remembered && remembered.workflow === null && remembered.workflowId !== recovered.workflow.workflowId) return null;
        // Recover the canonical workflow only over the untouched initial template.
        // Recovery remains observation-only until fresh simulation and owner Review.
        if (!conversationBound && workflowRef.current === initialWorkflow.current && initialWorkflow.current.revision === 0 &&
            initialWorkflow.current.nodes.every(node => node.actionType.startsWith('mock-'))) restoreRef.current(recovered.workflow);
        setRun(recovered); setRecoveryOnly(true);
        // BUILD-FLOFI-EXECUTION-PERFORMANCE-001: a run that came back with a submitted transaction keeps being followed (read-only observe; nothing
        // is signed, submitted or retried), instead of waiting for "Check result" or the worker's backoff.
        if (!publicFollowSettled(recovered)) {
          // Applied only while that run is still the page's run: a newer simulation is never replaced by an older run's observation.
          const sameRun = (current: PublicRun | null) => current?.quote.executionId === id;
          let following = true;
          void tracked(id, observeUntilSettled(async () => {
            const observed = unwrap(await publicObserve(id));
            if (!cancelled) setRun(current => { following = sameRun(current); return following ? observed : current; });
            return observed;
          }, publicFollowSettled, { active: () => !cancelled && following, timeoutMs: OBSERVATION_TIMEOUT_MS, transient: observationTransient })).catch(() => undefined);
        }
      }
      return recovered;
    }).catch(() => null);
    return () => { cancelled = true; };
  }, []);
  /** False: another workflow is shown by now. Throws when the bridge this Base swap funds cannot serve what the swap would deliver at least: that quote is not offered for authorization. */
  const nextBridgeHolds = useCallback(async (made: PublicRun, workflow: unknown, account: string | undefined): Promise<boolean> => {
    if (!sequence || sequence.finished || made.quote.chainId !== 8453) return true;
    try {
      await checkFundedBridge(sequence.steps, sequence.cursor, made.quote.minimumOut, account, async request => (await import('../app/universal-router-action')).universalDiscover(request));
    } catch (cause) {
      if (workflowRef.current !== workflow) return false;
      setSource(null); // Preserve the record, retire any earlier Review of this same swap.
      throw cause;
    }
    return workflowRef.current === workflow;
  }, [sequence]);
  const simulate = useCallback(() => guarded(`Reading ${swapProfile(authoredChain)?.network ?? 'Base Sepolia'}`, () => whileHeld(replacing, async () => {
    const profile = swapProfile(authoredChain);
    if (!available) throw new Error(profile?.kind === 'CATALOG' ? 'PUBLIC_NETWORK_UNAVAILABLE' : 'PUBLIC_RECORDING_OFF');
    // BUILD-FLOFI-EXECUTION-CONSISTENCY-001: a saved swap still being read back decides first, like one already shown: it may be in flight, and arriving
    // after the new Review it would take that Review off the page. Nothing is asked again; the read made at opening is awaited.
    const workflow = workflowRef.current;
    const held = run ? null : await saved.current, known = run ?? held, observing = recoveryOnly || held !== null;
    // Review CH2: a 0x Gasless trade that may still settle (relayed, or "failed" before its signed deadline) blocks a new swap exactly like a
    // native transaction in flight: the owner could otherwise swap twice while the first trade still lands.
    if (known?.attempts.some(a => ['PREPARED', 'HASH', 'PENDING', 'UNKNOWN'].includes(a.state)) || (known?.gasless ?? []).some(gaslessUnsettled))
      throw new Error('ATTEMPT_ALREADY_ACTIVE');
    if (workflowRef.current !== workflow) return;
    const journey = createJourney({ operation: 'swap', network: profile ? `eip155:${profile.chainId}` : 'eip155:8453', provider: 'Uniswap V3' });
    journey.mark('review_requested');
    const approval = known?.attempts.at(-1);
    const resumeApproval = Boolean(known && !known.outcome && approval?.step === 'approval' &&
      approval.state === 'CONFIRMED' && (observing && sameWorkflow(known.workflow, workflow) || source === workflow));
    // The same purchase, reopened from a saved plan with its fields in another order: a Review binds the exact bytes, so it gets a run of its own. The record is
    // read again first, because its swap may have been requested in another tab since.
    if (known && !resumeApproval && publicRunApprovedOnly(known) && canonicalContent(known.workflow) === canonicalContent(workflow)) {
      const latest = unwrap(await publicStatus(known.quote.executionId));
      if (!publicRunApprovedOnly(latest) && publicRunInProgress(latest)) { setRun(current => current?.quote.executionId === latest.quote.executionId ? latest : current); throw new Error('ATTEMPT_ALREADY_ACTIVE'); }
    }
    const owner = profile && ownerBoundSwapReview(profile) ? await wallet.session() : null;
    if (profile && ownerBoundSwapReview(profile) && !owner) throw new Error('WALLET_NOT_CONNECTED');
    // BUILD-FLOFI-GAS-ABSTRACTION-MULTICHAIN-003: on Robinhood Chain a connected wallet lets the quote decide how the network fee is paid
    // (its ETH first; 0x Gasless only when ETH is short). Read silently; without a wallet the quote is made as before.
    // MASTER-003 P05: on Base it lets the quote bind what its wallet requests cost in network fee.
    const gasOwner = profile?.kind === 'CATALOG' && [4663, 8453].includes(profile.chainId) && !ownerBoundSwapReview(profile) ? await wallet.session() : null;
    if (owner && profile?.kind !== 'CATALOG' && owner.chainId !== profile?.chainHex) throw new Error('WRONG_WALLET_CHAIN');
    if (resumeApproval && known?.quote.ownerReview && owner?.account !== known.quote.ownerReview.account) throw new Error('OWNER_REVIEW_MISMATCH');
    // P0 hotfix (execution continuity): a confirmed approval is shown as confirmed as soon as its receipt is; on an owner-bound network the swap's
    // fresh Review still needs the approval's allowance read-back, so it is observed first (read-only; nothing is signed or sent).
    if (resumeApproval && known?.quote.ownerReview && approval?.nativeAfter === null) {
      const observed = unwrap(await publicObserve(known.quote.executionId));
      setRun(current => current?.quote.executionId === observed.quote.executionId ? observed : current);
      if (observed.attempts.at(-1)?.nativeAfter === null) throw new Error('APPROVAL_NOT_RECONCILED');
    }
    if (workflowRef.current !== workflow) return;
    // MASTER-003 P06: the Review accepted for the approval was the swap's too and ran out (or left FloFi Wallet too little time to confirm): the new one says so.
    const lapsed = resumeApproval && reviewContinuesToSwap(known) && (Date.now() >= Date.parse(known!.quote.expiresAt) || error === 'FLOFI_WALLET_REVIEW_EXPIRING');
    const result = resumeApproval ? await publicRefresh(known!.quote.executionId) :
      await publicPrepare(workflow as unknown as SemanticWorkflow, owner?.account ?? gasOwner?.account);
    if (workflowRef.current !== workflow) return;
    const prepared = unwrap(result);
    if (!await nextBridgeHolds(prepared, workflow, owner?.account ?? gasOwner?.account)) return;
    localStorage.setItem(KEY, prepared.quote.executionId); markTab(prepared.quote.executionId);
    journey.mark('review_ready'); journeyRef.current = journey;
    setSource(workflow as unknown as SemanticWorkflow); setRecoveryOnly(false); setRun(prepared); shownRun.current = prepared.quote.executionId;
    setRequoted(lapsed ? { code: 'QUOTE_EXPIRED_REVIEW_REQUIRED', runId: prepared.quote.executionId } : null);
  })), [guarded, available, run, recoveryOnly, source, authoredChain, wallet, error, nextBridgeHolds]);
  const review = useCallback(() => guarded('Reviewing swap', async () => {
    if (!run || retired) throw new Error('REVIEW_REQUIRED');
    setRun(unwrap(await publicReview(run.quote.executionId, run.quote.manifestHash)));
    setRequoted(null);
  }), [guarded, run, retired]);
  const observe = useCallback((): Promise<void> => busyRef.current ? Promise.resolve() : new Promise((resolve, reject) => guarded('Checking transaction', async () => {
    const shown = workflowRef.current.workflowId;
    try {
      if (!run) throw new Error('EXECUTION_NOT_FOUND');
      // A request whose hash only this browser holds is recorded first: without it there is nothing to observe.
      if (savedPublicHash(run)) setRun(unwrap(await recordedRun(run.quote.executionId)));
      setRun(unwrap(await publicObserve(run.quote.executionId)));
      resolve();
    } catch (cause) { if (workflowRef.current.workflowId === shown) setError(error); reject(cause); }
  })), [guarded, run, error]);
  // Switching only asks the wallet to move to the quoted (else the authored) swap's chain; it never signs or sends.
  const switchNetwork = useCallback(() => guarded('Switching wallet network', async () => {
    const profile = swapProfile((unrelated ? null : run)?.quote.chainId ?? workflowRef.current.nodes.find(n => n.actionType === 'asset.swap.exact-input')?.chainId);
    if (!profile) throw new Error('REVIEW_REQUIRED');
    await wallet.switchTo(profile.chainHex);
  }), [guarded, wallet, run, unrelated]);
  /**
   * BUILD-FLOFI-GAS-ABSTRACTION-MULTICHAIN-003 (ADR-0010 §5): a reviewed 0x Gasless swap. The server prepares the signing attempt; the page checks
   * the typed data is exactly the reviewed one, asks the wallet for the approval (when needed) and the trade, and hands both signatures to the
   * server, which verifies them and relays them to 0x once. A declined or unclear prompt submits nothing; an unclear relay is only observed.
   */
  const executeGasless = useCallback(async (current: PublicRun, provider: EvmProvider, account: string, startedAt: number, superseded: () => boolean) => {
    const id = current.quote.executionId;
    const begun = await publicBeginGasless(id, account);
    if (!begun.ok) {
      const status = await publicStatus(id);
      if (status.ok) setRun(status.value);
      throw new Error(begun.code);
    }
    const { attempt } = begun.value;
    const journey = journeyRef.current ?? createJourney({ operation: 'swap', network: `eip155:${current.quote.chainId}`, provider: '0x' });
    journeyRef.current = null;
    journey.mark('authorize_clicked', startedAt);
    journey.describe({ wallet: usesFloFiWallet(account) ? 'privy-embedded' : 'external' });
    const finish = (outcome: Parameters<typeof journey.event>[0]) => reportJourney(journey.event(outcome));
    const acceptCurrent = (value: PublicRun) => setRun(shown => shown?.quote.executionId === id && !publicRunRegresses(shown, value) ? value : shown);
    const report = async (kind: 'REJECTED' | 'ABANDONED') => {
      try { const result = await publicReportGasless(id, attempt.attemptId, { kind }); if (result.ok) acceptCurrent(result.value); } catch { /* nothing was submitted either way */ }
    };
    acceptCurrent({ ...current, gasless: [...(current.gasless ?? []).map(a => a.state === 'SIGNING' ? { ...a, state: 'ABANDONED' as const } : a), attempt] });
    if (!gaslessRequestMatches(current.quote, begun.value, account)) { await report('ABANDONED'); throw new Error('TRANSACTION_ARTIFACT_CHANGED'); }
    const profile = swapProfile(current.quote.chainId);
    const actualChain = await provider.request({ method: 'eth_chainId' }), accounts = await provider.request({ method: 'eth_accounts' });
    if (!profile || typeof actualChain !== 'string' || actualChain.toLowerCase() !== profile.chainHex || !Array.isArray(accounts) || typeof accounts[0] !== 'string' ||
        accounts[0].toLowerCase() !== account) { await report('ABANDONED'); throw new Error('WRONG_WALLET_CHAIN'); }
    if (superseded()) { await report('ABANDONED'); throw new Error('REVIEW_REQUIRED'); }
    busyRef.current = false; setBusy(null);
    setSigningAttempt(attempt.attemptId);
    journey.mark('wallet_open');
    let approval: string | null = null, trade: string;
    try {
      // FloFi Wallet signs only for the reviewed run it is told about, once per prompt (no effect on any other wallet).
      if (begun.value.approval) { bindFloFiSigning(provider, signingContextOf(id, 'robinhood-swap')); approval = await signGaslessTypedData(provider, account, begun.value.approval); }
      // The second prompt is a request of its own: it is not opened for a swap edited or replaced during the first.
      if (superseded()) throw new Error('REVIEW_REQUIRED');
      bindFloFiSigning(provider, signingContextOf(id, 'robinhood-swap'));
      trade = await signGaslessTypedData(provider, account, begun.value.trade);
    } catch (cause) {
      journey.mark('user_decision'); finish(rejected(cause) ? 'rejected' : 'inconclusive');
      // Nothing leaves this page without both signatures: a declined, refused or unclear prompt submitted nothing.
      await report(rejected(cause) ? 'REJECTED' : 'ABANDONED');
      const refusal = floFiRefusal(cause);
      if (refusal) throw new Error(refusal, { cause });
      if (rejected(cause)) throw new Error('WALLET_AUTHORIZATION_REJECTED', { cause });
      throw new Error(cause instanceof Error && /^(?:ZEROX_SIGN|REVIEW_REQUIRED$)/.test(cause.message) ? cause.message : 'GASLESS_SIGNATURE_NOT_RECEIVED', { cause });
    } finally { setSigningAttempt(shown => shown === attempt.attemptId ? null : shown); }
    journey.mark('user_decision');
    // Signed, and nothing sent yet: a swap edited or replaced while the prompts were open is not submitted.
    if (superseded()) { finish('inconclusive'); await report('ABANDONED'); throw new Error('REVIEW_REQUIRED'); }
    // From here it may be relayed: shown as submitting, so that no other swap is prepared beside it (`gaslessUnsettled`).
    setRun(shown => shown?.quote.executionId === id ? { ...shown, gasless: (shown.gasless ?? []).map(a => a.attemptId === attempt.attemptId ? { ...a, state: 'SUBMITTING' as const } : a) } : shown);
    const submitted = await publicSubmitGasless(id, attempt.attemptId, { trade, approval }).catch(() => null);
    if (!submitted?.ok) {
      const status = await publicStatus(id).catch(() => null);
      if (status?.ok) acceptCurrent(status.value);
      // The server records the submission before relaying it: a submission it may have relayed is only observed, never repeated.
      if (!submitted || status?.ok && gaslessUnsettled(status.value.gasless?.at(-1))) { finish('inconclusive'); throw new Error('SUBMISSION_RESULT_UNKNOWN'); }
      finish('failed'); throw new Error(submitted.code);
    }
    acceptCurrent(submitted.value);
    journey.mark('submission');
    try {
      const followed = await tracked(id, observeUntilSettled(async () => {
        const observed = unwrap(await publicObserve(id)); acceptCurrent(observed);
        if (observed.outcome) { journey.mark('confirmation'); journey.mark('reconciliation'); }
        return observed;
      }, gaslessSettled, { active: () => mountedRef.current, timeoutMs: OBSERVATION_TIMEOUT_MS, transient: observationTransient }));
      finish(followed.value?.outcome ? 'reconciled' : followed.value?.gasless?.at(-1)?.state === 'FAILED' ? 'failed' : 'in_progress');
    } catch (cause) { finish('in_progress'); throw new Error('SUBMISSION_RESULT_UNKNOWN', { cause }); }
  }, []);
  const execute = useCallback(() => guarded('Preparing transaction', async () => {
    const startedAt = performance.now(), editing = workflowRef.current;
    if (!run || retired || shownRun.current !== run.quote.executionId) throw new Error('REVIEW_REQUIRED');
    const superseded = () => replacing.current || workflowRef.current !== editing || shownRun.current !== run.quote.executionId;
    if (run.reviewedManifestHash !== run.quote.manifestHash) throw new Error('REVIEW_REQUIRED');
    const provider = injected();
    if (!provider) throw new Error('WALLET_NOT_FOUND');
    // The quoted chain fixes the only chain the wallet may be on; it is read again just before the single send.
    const profile = swapProfile(run.quote.chainId);
    if (!profile) throw new Error('WRONG_WALLET_CHAIN');
    let session = await wallet.session();
    if (!session) session = await wallet.connect();
    if (!session) throw new Error('WALLET_CONNECTION_REJECTED');
    if (session.chainId !== profile.chainHex) throw new Error('WRONG_WALLET_CHAIN');
    assertFloFiReviewTime(provider, run.quote.expiresAt);
    // Before anything is prepared: on an owner-bound network the attempt reserves the wallet's nonce, also when it is then stopped.
    if (superseded()) throw new Error('REVIEW_REQUIRED');
    if (run.quote.gas?.mechanism === 'ZEROX_GASLESS_SWAP') return executeGasless(run, provider, session.account, startedAt, superseded);
    const begun = await publicBegin(run.quote.executionId, session.account);
    if (!begun.ok) {
      const current = await publicStatus(run.quote.executionId);
      if (current.ok) setRun(current.value);
      // Nothing was prepared for the wallet: the run has exactly the requests it had.
      const untouched = current.ok && current.value.attempts.length === run.attempts.length;
      // MASTER-003 P06: the Review accepted for both requests no longer covers the swap, and the server already bound the swap's own: that one is shown, with why.
      // KAN-122: the same for any Review the server replaced here (it expired, or the market or the fee left its bounds), as the bridges and pools do: the fresh one is
      // shown for a new authorization, instead of an error that hides it and asks for another simulation.
      if (current.ok && (reviewContinuesToSwap(run) || untouched && RENEWED_REVIEW.includes(begun.code)) && !current.value.reviewedManifestHash && current.value.quote.manifestHash !== run.quote.manifestHash) {
        // The bridge that comes next is asked about the new minimum, as a simulation asks (`nextBridgeHolds`).
        if (await nextBridgeHolds(current.value, editing, session.account)) setRequoted({ code: begun.code, runId: run.quote.executionId });
        return;
      }
      // The server only asked to wait (a node behind the approval's block, the run in use for a moment): that Review stands, and "Continue to swap" with it.
      if (current.ok && ['APPROVAL_NOT_RECONCILED', 'EXECUTION_BUSY'].includes(begun.code) && reviewContinuesToSwap(current.value) && current.value.quote.manifestHash === run.quote.manifestHash) {
        setRequoted({ code: begun.code, runId: run.quote.executionId }); return;
      }
      // KAN-122: the network did not answer the last check, or the run was in use for a moment. The same quote stays on screen and can be tried again: with the Review the server kept, or, where
      // it retired that Review (a network that binds the owner), with a new acceptance of it.
      if (current.ok && untouched && ['PUBLIC_RPC_UNAVAILABLE', 'EXECUTION_BUSY'].includes(begun.code) && [run.quote.manifestHash, null].includes(current.value.reviewedManifestHash)
        && current.value.quote.manifestHash === run.quote.manifestHash) { setRequoted({ code: begun.code, runId: run.quote.executionId }); return; }
      throw new Error(begun.code);
    }
    setRequoted(null);
    const { attempt, tx } = begun.value;
    const journey = journeyRef.current ?? createJourney({ operation: 'swap', network: `eip155:${run.quote.chainId}`, provider: 'Uniswap V3' });
    journeyRef.current = null;
    journey.mark('authorize_clicked', startedAt);
    journey.describe({ wallet: usesFloFiWallet(session.account) ? 'privy-embedded' : 'external' });
    const finish = (outcome: Parameters<typeof journey.event>[0]) => reportJourney(journey.event(outcome));
    const acceptCurrent = (value: PublicRun) => setRun(current => current?.quote.executionId === run.quote.executionId && !publicRunRegresses(current, value) ? value : current);
    const clearSigning = () => setSigningAttempt(current => current === attempt.attemptId ? null : current);
    // BUILD-FLOFI-EXECUTION-PERFORMANCE-001: `begin` saved exactly this run plus its new attempt, so the page shows it at once instead of a
    // status round trip (server actions run one at a time) before the wallet request. The next report returns the durable record.
    // A begun attempt bound to a manifest this page did not show (the run was re-reviewed elsewhere) is never sent: fail closed, as the
    // artifact check below does, and show the durable record.
    if (attempt.executionId !== run.quote.executionId || attempt.manifestHash !== run.quote.manifestHash) {
      acceptCurrent(unwrap(await publicReport(run.quote.executionId, attempt.attemptId, { kind: 'UNKNOWN' })));
      throw new Error('TRANSACTION_ARTIFACT_CHANGED');
    }
    acceptCurrent({ ...run, attempts: [...run.attempts, attempt] });
    // BUILD-FLOFI-BRIDGE-LIVE-FIX-003: the wallet request carries exactly the reviewed native value to the reviewed target (see swapWalletRequestMatches).
    if (!swapWalletRequestMatches(run.quote, attempt.step, tx, profile, session.account) || await calldataDigest(tx.data) !== attempt.calldataDigest) {
      unwrap(await publicReport(run.quote.executionId, attempt.attemptId, { kind: 'UNKNOWN' }));
      throw new Error('TRANSACTION_ARTIFACT_CHANGED');
    }
    const actualChain = await provider.request({ method: 'eth_chainId' });
    const accounts = await provider.request({ method: 'eth_accounts' });
    if (typeof actualChain !== 'string' || actualChain.toLowerCase() !== profile.chainHex ||
        !Array.isArray(accounts) || typeof accounts[0] !== 'string' || accounts[0].toLowerCase() !== session.account) {
      unwrap(await publicReport(run.quote.executionId, attempt.attemptId, { kind: 'UNKNOWN' }));
      throw new Error('WRONG_WALLET_CHAIN');
    }
    // The last check before the wallet: an edit since Execute stops the request here. The wallet was never asked, so the attempt ends as not sent.
    if (superseded()) {
      await publicReport(run.quote.executionId, attempt.attemptId, { kind: 'REJECTED' }).then(result => { if (result.ok) acceptCurrent(result.value); }).catch(() => undefined);
      throw new Error('REVIEW_REQUIRED');
    }
    let hash: unknown;
    busyRef.current = false; setBusy(null);
    setSigningAttempt(attempt.attemptId);
    // BUILD-FLOFI-AUTH-WALLETS-001: FloFi Wallet signs only for the reviewed run it is told about (no effect on any other wallet).
    bindFloFiSigning(provider, signingContextOf(run.quote.executionId, 'base-sepolia-swap'));
    journey.mark('wallet_open');
    try { hash = await watchWalletResponse(provider, () => provider.request({ method: 'eth_sendTransaction', params: [tx] }), () => {
      clearSigning();
      void publicReport(run.quote.executionId, attempt.attemptId, { kind: 'UNKNOWN' }).then(result => { if (result.ok) acceptCurrent(result.value); }).catch(() => undefined);
    }); }
    catch (cause) {
      journey.mark('user_decision'); finish(rejected(cause) ? 'rejected' : 'inconclusive');
      // BUILD-FLOFI-E2E-RELIABILITY-001 (frontend review): the wallet's answer decides what is said, even when recording it fails — an unknown
      // result is never turned into a generic failure ("nothing was sent") by a report that could not be saved.
      try { acceptCurrent(unwrap(await publicReport(run.quote.executionId, attempt.attemptId, { kind: rejected(cause) ? 'REJECTED' : 'UNKNOWN' }))); }
      catch (reportError) { if (!rejected(cause) && !floFiRefusal(cause)) throw new Error('SUBMISSION_RESULT_UNKNOWN', { cause: reportError }); }
      const refusal = floFiRefusal(cause);
      if (refusal) throw new Error(refusal, { cause });
      if (rejected(cause)) throw new Error('WALLET_AUTHORIZATION_REJECTED', { cause });
      throw new Error('SUBMISSION_RESULT_UNKNOWN', { cause });
    }
    finally { clearSigning(); }
    journey.mark('user_decision');
    if (typeof hash !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(hash)) {
      finish('inconclusive');
      try { acceptCurrent(unwrap(await publicReport(run.quote.executionId, attempt.attemptId, { kind: 'UNKNOWN' }))); }
      catch (reportError) { throw new Error('SUBMISSION_RESULT_UNKNOWN', { cause: reportError }); }
      throw new Error('SUBMISSION_RESULT_UNKNOWN');
    }
    const txHash = hash.toLowerCase();
    localStorage.setItem(KEY + ':' + attempt.attemptId, txHash);
    // BUILD-FLOFI-E2E-RELIABILITY-001: once the wallet returned a hash, a failure to record or follow it is never "nothing was sent": the hash is
    // kept for recovery and the outcome is unknown until observed (a classified engine answer such as a reconciliation mismatch keeps its code).
    const afterHash = (cause: unknown) => { const code = publicSwapErrorCode(cause);
      return /^(PUBLIC_OPERATION_FAILED|CLOUD_API_.*|.*_UNAVAILABLE|.*TIMEOUT.*)$/.test(code) ? new Error('SUBMISSION_RESULT_UNKNOWN', { cause }) : cause; };
    try { acceptCurrent(unwrap(await publicReport(run.quote.executionId, attempt.attemptId, { kind: 'HASH', txHash }))); }
    catch (cause) { finish('inconclusive'); throw afterHash(cause); }
    // The wallet sent it and returned its hash: for this flow submission and the hash are the same moment.
    journey.mark('submission'); journey.mark('hash');
    try {
      const followed = await tracked(run.quote.executionId, observeUntilSettled(async () => {
        const observed = unwrap(await publicObserve(run.quote.executionId)); acceptCurrent(observed);
        const state = observed.attempts.at(-1)?.state;
        if (state === 'CONFIRMED' || state === 'REVERTED') journey.mark('confirmation');
        if (observed.outcome) journey.mark('reconciliation');
        return observed;
      // The same stopping rule as the follow after a reload: a hash without a receipt yet (HASH) keeps being followed, and so does a confirmed swap
      // until its result is recorded. A read that did not answer (the network, or the run held by the worker's own observation) does not end it.
      }, publicFollowSettled, { active: () => mountedRef.current, timeoutMs: OBSERVATION_TIMEOUT_MS, transient: observationTransient }));
      const state = followed.value?.attempts.at(-1)?.state;
      finish(state === 'REVERTED' ? 'failed' : state === 'UNKNOWN' ? 'inconclusive' : followed.value?.outcome ? 'reconciled' : 'in_progress');
    } catch (cause) { finish('in_progress'); throw afterHash(cause); }
  }), [guarded, run, retired, wallet, executeGasless, nextBridgeHolds]);
  // BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P11): the page's own follow is bounded, and one that ended (or never started: the tab was suspended while the wallet
  // was open) left the last state on screen while the worker went on. The run's DURABLE record (`status`: no chain read, no observation) is re-read while
  // the page is visible until it is final, so the card, the chat, progress and history show the result every other surface shows, without a manual check.
  // A final answer also clears the notice of a request that could not complete. Nothing is observed, signed or submitted.
  useDurableRecordSync<{ readonly id: string; readonly run: PublicRun }>({ record: run ? { id: run.quote.executionId, run } : null, busy: () => busyRef.current || signingAttempt !== null,
    epoch: () => operationEpoch.current, visible: () => run?.quote.executionId ?? null, due: shown => Boolean(shown && followingRun !== shown.id && publicSyncDue(shown.run)),
    adopt: (shown, incoming) => Boolean(shown && shown.id === incoming.id && publicSyncDue(shown.run) && !publicRunRegresses(shown.run, incoming.run)),
    read: async shown => { const result = await recordedRun(shown.id); return result.ok ? { ok: true, value: { id: result.value.quote.executionId, run: result.value } } : { ok: false }; },
    accept: ({ run: value }) => { setRun(value); if (!publicSyncDue(value)) setError(null); } });
  const signing = Boolean(signingAttempt && (run?.attempts.some(attempt => attempt.attemptId === signingAttempt) || run?.gasless?.some(attempt => attempt.attemptId === signingAttempt)));
  return <Context.Provider value={{ available, catalogAvailable, chainAvailable, availabilityKnown: availability.known, run: unrelated ? null : run, recoveryOnly: recoveryOnly && !unrelated, retired: retired && !unrelated, busy, signing, error, following: Boolean(followingRun && followingRun === run?.quote.executionId),
    requoted: requoted && requoted.runId === run?.quote.executionId ? requoted : null, simulate, review, execute, observe, switchNetwork }}>{children}</Context.Provider>;
}
export function usePublicTestnet(): Store { const value = useContext(Context); if (!value) throw new Error('PUBLIC_TESTNET_PROVIDER_MISSING'); return value; }
