// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { savedWorkflowHash } from '../domain/saved-workflow';
import { AUTHORIZATION_REFUSAL_TEXT, FUNDING_REFUSAL_TEXT } from '../domain/editor-run';
import { useLocale } from '../i18n/locale';

/**
 * BUILD-MCP-002 → BUILD-FLOFI-UX-UI-002: the FloFi side of an external proposal (`/approve#<secret>`). A valid link opens FloFi's normal
 * Canvas with the proposal's action cards already on it (the server's re-composed canonical workflow; seeing it grants nothing) and a
 * compact notice inside the workspace: where the proposal came from, that nothing is authorized yet, the real-funds and AI/third-party
 * disclosures, the owner's status-sharing choice and the wallet connection. As soon as a wallet of the workflow's namespace is proven —
 * an existing FloFi sign-in session or one sign-in message — the existing claim runs: the server re-verifies the proposal, the requester's
 * claim rule (e.g. a channel's intended wallet) and policy, the canonical workflow is restored through the validated path and the server
 * marks it applied only if it hashes exactly to the proposal. Until then Simulate and Execute stay closed. From there it is FloFi's own
 * flow: fresh simulation, Strategy Manifest Review, explicit approval, wallet signatures. An already applied proposal (a reload, another
 * tab) is restored only on the owner's explicit choice, so an interrupted run's recovery is never replaced silently. This component
 * never builds, signs or sends a transaction.
 *
 * BUILD-SOLANA-TRANSFER-UX-001: one compact notice for both presentations of `/approve` — the minimal signing surface (default) and the
 * Canvas ("View on Canvas"). One row (source, status, the wallet action), the status-sharing choice, and everything else (facts, workflow
 * hash, disclosures, mobile wallet handoff) in a collapsed details element. The proven wallet that loaded the proposal is reported so the
 * workspace only authorizes with that same signer (a different connected wallet needs its own proof and a fresh simulation).
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { BitcoinChatCard } from './dashboard/bitcoin-chat-card';
import { ApprovalBitcoinBridge } from './approval-bitcoin-bridge';
import { bitcoinPaymentsOf, bitcoinSendRequest } from '../domain/bitcoin-transfer-authoring';
import { appliedMcpApprovalView, approvalHandoffPreview, approvalHandoffView, claimApprovalHandoff, markApprovalApplied, openBrowserApprovalHandoff, resumeApprovalHandoff, setAppliedDeveloperSharing, setAppliedMcpSharing, setApprovalSharing } from '../app/approve-action';
import { DEVELOPER_LINK_PREFIX } from '../developer/link-format';
import { AUTOMATION_LINK_PREFIX } from '../automations/link-format';
import { EDITOR_LINK_PREFIX } from '../editor/link-format';
import type { ApprovalPreview } from '../platform/approve';
import { APPROVAL_SECRET_FORMAT } from '../platform/approval-link-format';
import { walletDeepLinks } from '../platform/wallet-links';
import { CIRCLE_REFUSAL } from '../domain/token-fee';
import { OWN_BATCH_REFUSAL, SOLANA_BATCH_FALLBACK, SOLANA_BATCH_REFUSAL, SOLANA_GROUP_REFUSAL, SOLANA_STEP_REFUSAL } from '../domain/approved-ux';
import { floFiWalletMessage } from '../wallet/flofi-signing';
import type { ClaimedProposal } from '../platform/approvals';
import { isBitcoinOriginBridgeNode, readBitcoinOriginBridge, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { useVisiblePoll } from '../state/settlement-sync';
import { useWorkflow } from '../state/workflow-store';
import type { SolanaWalletChain } from '../wallet/solana-wallet';
import { useWalletProof, WalletProof, walletProofMessage } from './wallet-proof';
import { useFloFiSignInOffered } from './flofi-wallet-continue';
import { APPROVAL_DECLINE_EVENT, type SigningCardRequest } from './signing-surface';
import { activeNetworkScope, mainnetCounterpart, TEST_NETWORK_NOT_AVAILABLE } from '../domain/network-scope';
import { networkIdentity } from '../domain/network-registry';
import { WorkflowRunPanel } from './workflow-run-panel';
import { occurrenceDate } from '../appv2/automation-reference';
import type { ApprovalOrigin } from '../platform/approve';
import { McpRoutePage, McpRouteState } from './mcp-route-state';
import { APPROVAL_NOTICE, approvalNoticePhase, type ApprovalNoticeExecution } from '../domain/approval-notice';

// BUILD-DEVELOPER-001: any FloFi approval link (MCP's `flofi_hs_…` and later surfaces' own tags); the server resolves which one.
const SECRET = APPROVAL_SECRET_FORMAT;
const STORAGE_KEY = 'flofi.approval.secret';
const RECOVERY_KEY = 'flofi.approval.id';
const REFERENCE = /^apr_[a-z2-7]{26}$/;
const TERMINAL = ['EXPIRED', 'SUPERSEDED', 'REVOKED', 'STALE'];
const STATUS_TEXT: Record<string, string> = {
  PENDING: 'Waiting for you', CLAIMED: 'Loaded for your wallet', APPLIED: 'In your FloFi workflow', EXPIRED: 'Expired', SUPERSEDED: 'Replaced by a newer request',
  REVOKED: 'Withdrawn', STALE: 'No longer reproducible',
};
/** Claim refusals the owner can act on, in plain words; `approvalNotice` words every other code. */
/** Refusals about the proposal or its rule: another wallet changes nothing of them. */
const NOT_THE_WALLET: ReadonlySet<string> = new Set([...Object.keys(FUNDING_REFUSAL_TEXT), 'AUTOMATION_OCCURRENCE_NOT_OPEN', 'AUTOMATION_PAUSED', 'AUTOMATION_NOT_ACTIVE', 'AUTOMATION_OPEN_ELSEWHERE', 'AUTOMATION_APPROVAL_WITHDRAWN', 'AUTOMATION_APPROVAL_LAPSED']);
const CLAIM_TEXT: Record<string, string> = {
  ...FUNDING_REFUSAL_TEXT, ...AUTHORIZATION_REFUSAL_TEXT,
  CHANNEL_INTENDED_WALLET_MISMATCH: 'This proposal was prepared for another wallet. Connect the wallet it names to load it.',
  HANDOFF_ALREADY_CLAIMED: 'Another wallet already opened this proposal. Ask for a new proposal.',
  // BUILD-FLOFI-UNIVERSAL-SINGLE-AUTH-MAINNET-001: a run authorization whose answer was lost, and two reviews of one run at once.
  DELEGATION_OUTCOME_UNKNOWN: 'FloFi did not answer in time. Your authorization may already be active: this page checks the run and finishes on its own, without asking your wallet again.',
  AUTHORIZATION_REVIEW_IN_PROGRESS: 'This authorization is being prepared in another window. Try again in a moment.',
  AUTOMATION_OWNER_MISMATCH: 'This automation belongs to another wallet. Connect the wallet that owns it.',
  EDITOR_WALLET_NOT_IN_ACCOUNT: 'This wallet does not belong to the FloFi account that started this workflow. Connect one of that account\'s wallets.',
  // BUILD-FLOFI-UNIVERSAL-WORKFLOW-002: user-funded groups, in plain words (never a raw code).
  USER_FUNDED_INSUFFICIENT_NATIVE_BALANCE: 'Your wallet does not hold enough of this network\'s native token to pay the fees of this group. Add funds to your own wallet, then try again.',
  USER_FUNDED_GASLESS_REQUIRES_STEP_MODE: 'Your wallet does not hold enough ETH on Robinhood Chain for the network fee of this batch, so nothing was sent. Run its swaps one step at a time: each swap can then pay its network fee from the tokens it swaps.',
  WORKFLOW_RUN_GROUP_IN_FLIGHT: 'A group of this workflow may still be executing from your wallet. Wait until it is reconciled, then try again.',
  WORKFLOW_RUN_GROUP_SIGNED: 'Something you already signed for this step is never replaced: end this workflow and start a new one.',
  WORKFLOW_EARLIER_STEP_FAILED: 'An earlier step did not complete, so this one cannot go on.',
  WORKFLOW_DELIVERY_SETTLING: 'The network is still confirming what the bridge delivered. Try again in a moment.',
  WORKFLOW_RUN_GROUP_NOT_DUE: 'This group can be authorized only when it becomes due, after the previous group reconciled.',
  USER_FUNDED_TRANSFER_RECIPIENT_NOT_EOA: 'A payment of ETH in this workflow goes to a contract, not a wallet, so it cannot run in one confirmation. Nothing was sent. Use another address for it.',
  USER_FUNDED_TRANSFER_RECIPIENT_DELEGATION_UNVERIFIED: 'A payment of ETH in this workflow goes to a smart account (EIP-7702) whose code FloFi has not reviewed, so it cannot run in one confirmation. Nothing was sent. Use another address for it.',
  USER_FUNDED_PREPARED_EXPIRED: 'This preparation expired. Authorize again to get fresh quotes.',
  EVM_SMART_ACCOUNT_REQUIRED: 'This group needs your address to already be a smart account on this network.',
  WALLET_WRONG_NETWORK: 'Switch your wallet to the network of this group, then try again.',
  WALLET_REQUEST_REJECTED: 'The request was rejected in your wallet. Nothing was signed.',
  WALLET_BATCH_SEND_UNCONFIRMED: 'Your wallet was asked to send this batch, but its answer never arrived, so FloFi cannot tell whether it was sent. Check your wallet\'s activity. FloFi will not ask your wallet for it again; the workflow can be ended once the prepared request expires.',
  WALLET_BATCH_NOT_SENT: 'Your wallet refused this batch before sending anything (it may not support it on this network). Nothing was sent; you can try again.',
  WALLET_BATCH_REFUSAL_RECORDED: 'FloFi recorded the refusal. It needs to check the network before you can confirm the steps separately.',
  WORKFLOW_RUN_FALLBACK_UNAVAILABLE: 'This batch cannot switch to separate confirmations. Check your wallet activity before trying again.',
  BATCH_PAYMENT_WALLET_REFUSED: 'Your wallet refused this Batch Payment. FloFi never splits it into separate transfers. Check your wallet activity before trying again.',
  WORKFLOW_RUN_FALLBACK_NOT_READY: 'FloFi is still waiting for the network to confirm the wallet request expired. Try again in a minute.',
  WORKFLOW_RUN_FALLBACK_UNPROVEN: 'FloFi could not verify that the batch stayed off-chain. Check your wallet activity before continuing.',
  WORKFLOW_RUN_FALLBACK_NOT_THIS_REQUEST: 'The workflow changed while FloFi checked the batch. Check its latest status.',
  WALLET_ACCOUNT_MISMATCH: 'Your wallet is locked or another account is selected. Unlock your wallet, select the account this run belongs to, and try again; nothing was sent.',
  // P0 universal execution: what the chain's own contracts say about a token, or what the network lacks, in plain words.
  SIMULATION_SWAP_OUTPUT_SHORT: 'A token in this batch does not deliver the full amount the swap sends (it charges a fee on transfer or changes balances), so it cannot be batched. Nothing was sent.',
  TOKEN_METADATA_MISMATCH: 'A token\'s contract does not match FloFi\'s catalog (its decimals differ on chain), so nothing was prepared.',
  CONTRACT_CODE_MISSING: 'A token in this workflow has no contract on this network, so nothing was prepared.',
  USER_FUNDED_DEADLINE_UNAVAILABLE: 'This network has no registered router to give the batch an on-chain expiry, so it is not offered as a batch. Nothing was sent.',
  SOLANA_WALLET_SESSION_REQUIRED: 'Connect the Solana wallet of this workflow (the one you proved), then try again.',
  // A group's preparation refused by its whole-batch simulation or fee reading: the Editor's words (one translation each). A preparation refusal
  // names no step, so these never carry a step number.
  // /approve cannot change the workflow's amounts (the run is bound to its hash): the way forward is the owner's position, Try this step again, or End.
  BORROW_UNSAFE_HEALTH_FACTOR: 'This Borrow would leave your Aave health factor below 2.0 after the batch, so nothing was sent. Supply more collateral or repay part of your debt from your wallet, then try again, or end the workflow.',
  WITHDRAW_UNSAFE_HEALTH_FACTOR: 'This Withdraw would leave your Aave health factor below 2.0 after the batch, so nothing was sent. Repay part of your debt or supply more collateral from your wallet, then try again, or end the workflow.',
  REPAY_PARTIAL_DEBT_REQUIRED: 'This Repay is no longer smaller than your current Aave debt, so it cannot be batched and nothing was sent. Once the workflow shows it stopped, Try this step again runs the Repay through its own flow (it reads your debt again), or end the workflow.',
  SIMULATION_REVERTED: 'FloFi simulated the whole batch and one of its calls would fail on chain now, so your wallet was not asked. Check the amounts, balances and allowances, then try again.',
  SWAP_MINIMUM_NOT_MET: 'A swap in this batch would deliver less than its signed minimum now, so your wallet was not asked. Try again for a fresh quote.',
  USER_FUNDED_SIMULATION_UNAVAILABLE: 'This network’s RPC cannot simulate the whole batch, so it is not offered in one confirmation and nothing was sent. Once the workflow shows it stopped, Try this step again confirms each step through its own flow, or end the workflow.',
  USER_FUNDED_L1_FEE_UNAVAILABLE: 'FloFi could not read this network\'s data fee, so the batch was not offered. Nothing was sent; try again.',
  // Review fixes, the Editor's words: a batch already handed out is never prepared a second time while it can still execute (refused before the
  // wallet is asked; this page shows no group validity, so no time — and the banner stays on screen, so its words stay true once the request has
  // expired: it is confirmed only within its validity, after which its on-chain deadline refuses it and the wallet would still pay the fee); a
  // second, different answer for one group (it may have run twice, never "nothing sent"); a browser that cannot keep the record that stops a
  // request from being sent twice (the wallet was not asked); and a wallet answer or report for a group FloFi had already stopped while its batch
  // was unanswered (it may have executed, never "nothing sent"; the run cannot record it any more).
  USER_FUNDED_PREPARED_STILL_VALID: 'FloFi already prepared a request for this step that may still be open in your wallet. Confirm it only within 10 minutes of when it was prepared (after that its on-chain deadline refuses it and your wallet would still pay the fee: reject it), or try again once it has expired; FloFi never prepares a second one that could run alongside it.',
  WALLET_BATCH_STATUS_MISMATCH: 'The wallet returned an invalid status for this batch or network. Check your wallet activity before continuing.',
  WALLET_BATCH_ANSWER_MISMATCH: 'Your wallet reported a different batch for this step than the one FloFi recorded: it may have run twice. Check your wallet\'s activity; FloFi recorded only the first.',
  WALLET_BATCH_HANDED_OUT_ELSEWHERE: 'This step\'s wallet request was already handed to another browser or wallet, and FloFi gives it only to that one: if it was confirmed there, it may already have executed. Continue in that browser; once the request has expired you can end the workflow here and check your wallet\'s activity.',
  GAS_SPONSORSHIP_WALLET_UNSUPPORTED: 'Your wallet does not support sponsored network fees on this network, and your balance there cannot pay them, so FloFi did not ask your wallet. Add native gas to this wallet, or use a wallet that supports sponsored fees, then try again.',
  WALLET_ATTEMPT_UNRECORDABLE: 'This browser could not keep a record of the request, so FloFi did not ask your wallet (that record is what stops a request from ever being sent twice). Allow site storage or use another browser, then try again.',
  WALLET_BATCH_ANSWERED_AFTER_STOP: 'Your wallet reported a batch for a step FloFi had already stopped: it may have executed. Check your wallet\'s activity; FloFi could not record it.',
  // The run's window has passed, or ends before a new wallet request could expire: nothing new is prepared, but a request prepared earlier may
  // still be in the wallet (never "nothing was sent"). The Editor's words.
  // BUILD-FLOFI-AUTOMATION-COMPLETE-001: an automation's approval whose occurrence, link or rule ended meanwhile.
  AUTOMATION_OCCURRENCE_NOT_OPEN: 'The time for this proposal has passed. The next one comes on its date.', AUTOMATION_PAUSED: 'Resume the automation first.',
  AUTOMATION_NOT_ACTIVE: 'This automation is not active, so nothing was started.', AUTOMATION_OPEN_ELSEWHERE: 'This payment was opened in another window or device. Finish it there. If you closed it, simulate again here.', AUTOMATION_APPROVAL_WITHDRAWN: 'This link was replaced or withdrawn. Open the proposal again in Automations.',
  AUTOMATION_APPROVAL_LAPSED: 'This link expired. Open the proposal again in Automations.',
  WORKFLOW_RUN_EXPIRED: 'This workflow\'s time window has ended, or ends too soon for a new wallet request, so FloFi does not prepare another one for it. If a request is still open in your wallet, check your wallet\'s activity; you can end the workflow once no request of it can still execute.',
  // ADR-0010: a network fee paid from the owner's USDC through Circle — refusals before anything is relayed (the Editor's words).
  ...CIRCLE_REFUSAL,
  // KAN-20: a Solana Batch Payment's refusals (its core's families, C.4's earlier request): the Editor's words, one translation each.
  ...SOLANA_BATCH_REFUSAL,
  ...SOLANA_STEP_REFUSAL,
  ...SOLANA_GROUP_REFUSAL,
  ...OWN_BATCH_REFUSAL,
};
// Display only. CLAIM_TEXT membership also controls wallet recovery, so keep it unchanged.
export function approvalNotice(code: string, fromApp = false) {
  if (code === 'APPROVALS_NOT_ENABLED' || code === 'MCP_OAUTH_NOT_ENABLED' || code === 'APPROVAL_STORE_UNAVAILABLE') return fromApp
    ? 'Approvals are unavailable right now. Return to the app that sent this link and try again later.' : 'Approvals are unavailable right now. Return to your assistant and try again later.';
  if (code === 'APPROVAL_ACCOUNT_REQUIRED') return 'Use the FloFi account connected to your assistant.';
  if (code === 'HANDOFF_NOT_FOUND') return 'Approval link not found.';
  if (code === 'HANDOFF_STALE') return 'This proposal is no longer available. Ask for a new one.';
  if (code === 'WORKFLOW_RUNS_NOT_ENABLED' || code === 'WORKFLOW_RUN_SINGLE_STEP_NOT_ENABLED') return 'This plan can’t run here.';
  if (code === 'HANDOFF_WORKFLOW_MISMATCH') return 'This plan no longer matches the proposal. Open the approval link again.';
  if (code === 'EVM_WALLET_NOT_FOUND') return walletProofMessage(code, 'eip155');
  if (code === 'APPROVAL_LINK_NOT_COPIED') return 'Link not copied. Try again.';
  if (code === 'APPROVAL_UNAVAILABLE') return 'Approval status unconfirmed. Reload to check.';
  return CLAIM_TEXT[code] ?? floFiWalletMessage(code) ?? (code.startsWith('SOLANA_BATCH_PAYMENT_')
    ? SOLANA_BATCH_FALLBACK : 'Status unconfirmed. Check the proposal before continuing.');
}
function unwrap<T>(result: { ok: true; value: T } | { ok: false; code: string }): T { if (!result.ok) throw new Error(result.code); return result.value; }
/**
 * The handoff secret travels only in the URL fragment; it is moved to this tab's session storage and removed from the address bar.
 * The removal must reach Next's router, whose `history.replaceState` patch is installed by its own mount effect, after this component's
 * (React runs an ancestor's effects after its descendants'). Removed before that, the router kept the secret in its URL and wrote it back
 * into the address bar on its next update (e.g. the refresh after a wallet sign-in sets a cookie), so it waits for this commit's effects.
 * With no fragment, this tab's stored link opens the proposal again: a reload, or the way back from a FloFi sign-in started on this page (P09).
 */
export function takeSecret(presented = typeof window === 'undefined' ? '' : window.location.hash): string | null {
  let fromHash: string;
  try { fromHash = decodeURIComponent(presented.slice(1)); } catch { return null; }
  if (SECRET.test(fromHash) || REFERENCE.test(fromHash)) {
    try {
      // History restoration may present the same consumed fragment again. Keep its owner-only recovery hint;
      // a different presented link must never inherit the previous proposal's hint.
      if (sessionStorage.getItem(STORAGE_KEY) !== fromHash) sessionStorage.removeItem(RECOVERY_KEY);
      sessionStorage.setItem(STORAGE_KEY, fromHash);
    } catch { /* storage may be unavailable; the page still works until reload */ }
    // The non-secret `?view=` presentation choice survives; only the fragment is removed.
    queueMicrotask(() => { if (window.location.hash === presented) window.history.replaceState(null, '', window.location.pathname + window.location.search); });
    return fromHash;
  }
  if (fromHash) return null;
  try { const stored = sessionStorage.getItem(STORAGE_KEY); return stored && (SECRET.test(stored) || REFERENCE.test(stored)) ? stored : null; } catch { return null; }
}

/**
 * `slot`: the workspace element the notice is rendered into (AppShell's notice slot). `onAvailabilityChange`: the workspace may show
 * (a usable proposal was resolved). `onGateChange`: Simulate and Execute must stay closed (the proposal is not yet loaded for the proven
 * wallet). `onClaimedWallet`: the proven wallet the loaded proposal belongs to (null until loaded). `onSigningCardChange` (V2-MCP-APPROVAL-UX-003):
 * what the signing card may say about this request (whether "Reject request" is offered, see `declinable`; whether an AI client sent it).
 */
export function ApprovalHandoff({ onAutomationId, onAutomationOrigin, onAutomationChange, slot = null, surface = 'canvas', embedded = false, onSurfaceChange, onAvailabilityChange, onGateChange, onSigningCardChange, onClaimedWallet, onClaimedDestination, execution = null }: { onAutomationId?: (id: string | null) => void; /** KAN-146: the automation and date the claimed proposal came from. */ onAutomationOrigin?: (origin: ApprovalOrigin | null) => void; onAutomationChange?: ((automation: boolean) => void) | undefined; slot?: HTMLElement | null;
  /** BUILD-FLOFI-UNIVERSAL-CHANNEL-EXECUTION-PARITY-001: the shown execution's phase (AppShell), so a loaded proposal's notice follows it. */
  execution?: ApprovalNoticeExecution;
  surface?: 'signing' | 'canvas'; embedded?: boolean; onSurfaceChange?: ((surface: 'signing' | 'canvas') => void) | undefined; onAvailabilityChange?: (available: boolean) => void;
  onGateChange?: (blocked: boolean) => void; onSigningCardChange?: (request: SigningCardRequest) => void; onClaimedWallet?: (wallet: string | null) => void;
  onClaimedDestination?: (wallet: { workflowId: string; address: string } | null) => void }) {
  const { language, t: tr } = useLocale();
  const { state, restoreWorkflow } = useWorkflow();
  const [secret, setSecret] = useState<string | null>(null);
  // BUILD-CHAT-E2E-001: a multi-step approval's view carries its run (`workflowRun`) once claimed.
  const [view, setView] = useState<(ClaimedProposal['view'] & { readonly receiptConsentAllowed?: true }) | null>(null);
  const [sharingOnly, setSharingOnly] = useState(false);
  const [preview, setPreview] = useState<ApprovalPreview | null>(null);
  const [{ error, sharingError }, reportError] = useState<{ error: string | null; sharingError: boolean }>({ error: null, sharingError: false });
  const setError = useCallback((error: string | null) => reportError({ error, sharingError: false }), []);
  const [busy, setBusy] = useState(false);
  const [share, setShare] = useState<boolean | null>(null);
  const [claimed, setClaimed] = useState(false);
  const [resolved, setResolved] = useState(false);
  const [recovery, setRecovery] = useState<ClaimedProposal | null>(null);
  const [closed, setClosed] = useState(false);
  // V2-MCP-APPROVAL-UX-003: who the rejected request came from ('' unnamed), set only by "Reject request"; null for any other close or a new link.
  const [declinedFrom, setDeclinedFrom] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [copied, setCopied] = useState(false);
  const [claimedBy, setClaimedBy] = useState<string | null>(null);
  const [claimedDestination, setClaimedDestination] = useState<{ workflowId: string; address: string } | null>(null);
  /** KAN-126: whether the claim or the run put its own workflow in the editor. A run that still waits for "Choose how to authorize" loads none yet. */
  const [applicable, setApplicable] = useState(false);
  const [origin, setOrigin] = useState<ApprovalOrigin | null>(null);
  const applying = useRef<number | null>(null);
  const acting = useRef(false);
  const generation = useRef(0);
  const previewed = useRef<number | null>(null);
  const autoClaimed = useRef<string | null>(null);
  // BUILD-FLOFI-MAINNET-PRODUCT-001: the public product proves and signs Solana on mainnet-beta only.
  const chain: SolanaWalletChain = activeNetworkScope() !== 'ENGINEERING' || view?.steps.some(s => s.network === 'solana') ? 'solana:mainnet' : 'solana:devnet';
  const proof = useWalletProof(view?.walletNamespace ?? null, chain), proven = proof.proven;
  // BUILD-CHAT-E2E-001: a workflow with EVM and Solana steps binds both of the owner's wallets when it is claimed, so both are proven first.
  const otherNamespace = view?.walletNamespaces?.find(namespace => namespace !== view.walletNamespace) ?? null;
  const secondProof = useWalletProof(otherNamespace, chain), allProven = proven && (!otherNamespace || secondProof.proven) ? proven : null;
  // BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P09): nobody is signed in to FloFi here (the server's answer), so this browser lists no FloFi wallet. Never inside a chat.
  const signInOffered = useFloFiSignInOffered(!embedded);
  // A Bitcoin deposit uses the locked UniSat approval card with its handoff id. The
  // generic automation Chat shell has no PSBT signing surface.
  const bitcoinSale = view?.steps.length === 1 && view.steps[0]?.network === 'bitcoin' && view.steps[0]?.action === 'bridge';
  // BUILD-FLOFI-AUTOMATION-COMPLETE-001: a repeated operation or workflow is a workflow run, step by step, as any other approval of several steps.
  const automationRun = view?.requesterKind === 'AUTOMATION_RULE' && view.executionPlan === 'SEQUENTIAL';
  const internal = view?.requesterKind === 'AUTOMATION_RULE' && !bitcoinSale && !automationRun;
  const automationChat = internal && Boolean(onAutomationChange);
  const exact = useMemo(() => {
    if (!automationChat || !claimed) return false;
    try { return savedWorkflowHash(state.workflow as SemanticWorkflow) === view.workflowHash; }
    catch { return false; } // An incomplete Canvas edit cannot stand in for the prepared workflow.
  }, [automationChat, claimed, state.workflow, view?.workflowHash]);
  const ownerPresent = proof.connected && proven && claimedBy && (view?.walletNamespace === 'solana' ? proven === claimedBy : proven.toLowerCase() === claimedBy.toLowerCase());
  const ready = Boolean(exact && ownerPresent && view?.status === 'APPLIED');
  const available = resolved && !sharingOnly && view !== null && !TERMINAL.includes(view.status) && !view.refusal;

  useEffect(() => {
    let request = 0;
    const load = async (presented?: string) => {
      const current = ++request, found = takeSecret(presented);
      const manage = new URLSearchParams(window.location.search).get('view') === 'receipt-sharing';
      generation.current++;
      onAvailabilityChange?.(false);
      setSecret(found); setView(null); setPreview(null); setResolved(false); setError(null); setClaimed(false); setApplicable(false); setOrigin(null); setShare(null); setRecovery(null); setClosed(false); setClaimedBy(null);
      setDeclinedFrom(null);
      setSharingOnly(manage);
      if (!found) { setResolved(true); return; }
      try {
        if (manage) {
          if (!REFERENCE.test(found)) throw new Error('HANDOFF_NOT_FOUND');
          const applied = await appliedMcpApprovalView(found);
          if (current === request) setView(unwrap(applied));
          return;
        }
        let capability = found;
        if (REFERENCE.test(found)) {
          const resumed = await resumeApprovalHandoff(found);
          if (current !== request) return;
          if (resumed.ok) { setRecovery(resumed.value); setView(resumed.value.view); return; }
          const opened = await openBrowserApprovalHandoff(found);
          if (current !== request) return;
          if (!opened.ok && opened.code === 'APPROVAL_APPLIED') {
            const applied = await appliedMcpApprovalView(found);
            if (current === request) setView(unwrap(applied));
            return;
          }
          capability = decodeURIComponent(new URL(unwrap(opened).approvalUrl).hash.slice(1));
        }
        if (current !== request) return;
        setSecret(capability);
        try { sessionStorage.setItem(STORAGE_KEY, capability); } catch { /* tab memory still works */ }
        const result = await approvalHandoffView(capability);
        if (current !== request) return;
        if (result.ok) {
          setView(result.value);
          try { sessionStorage.setItem(RECOVERY_KEY, result.value.approvalId); } catch { /* optional recovery hint */ }
          // BUILD-FLOFI-UX-UI-002: an open proposal's cards go straight onto the Canvas; only the exact proposal behind this link is accepted.
          if (result.value.status === 'PENDING' && !result.value.refusal) {
            const shown = await approvalHandoffPreview(capability).catch(() => null);
            if (current !== request) return;
            if (shown?.ok && shown.value.approvalId === result.value.approvalId && shown.value.workflowHash === result.value.workflowHash) setPreview(shown.value);
          }
        } else {
          let id: string | null = null;
          try { id = sessionStorage.getItem(RECOVERY_KEY); } catch { /* no recovery hint */ }
          const resumed = id && REFERENCE.test(id) ? await resumeApprovalHandoff(id) : null;
          if (current !== request) return;
          if (resumed?.ok) { setRecovery(resumed.value); setView(resumed.value.view); }
          else setError(result.code);
        }
      } catch (cause) { if (current === request) setError(cause instanceof Error && /^[A-Z][A-Z0-9_]{2,80}$/.test(cause.message) ? cause.message : 'APPROVAL_UNAVAILABLE'); }
      finally { if (current === request) setResolved(true); }
    };
    // The product's skip link is a local anchor, not a new approval handoff. A fragment change is read from its event: by the time the
    // event is handled, Next's router may already have rewritten the address bar to its canonical URL, which drops the fragment.
    const hashChanged = (event: Event) => {
      const presented = event instanceof HashChangeEvent ? new URL(event.newURL).hash : window.location.hash;
      if (presented !== '#workspace' && presented !== '#appv2-main') void load(presented);
    };
    void load();
    window.addEventListener('hashchange', hashChanged);
    window.addEventListener('popstate', hashChanged);
    return () => { request++; generation.current++; window.removeEventListener('hashchange', hashChanged); window.removeEventListener('popstate', hashChanged); };
  }, [onAvailabilityChange, reload]);
  useEffect(() => {
    onAutomationChange?.(internal);
    onAvailabilityChange?.(available && (!automationChat || ready));
    return () => onAvailabilityChange?.(false);
  }, [available, automationChat, ready, internal, onAutomationChange, onAvailabilityChange]);
  // BUILD-FLOFI-INFRA-HARDENING-001 (P06): while the page is seen, never two reads at a time, and at once when the person comes back to it. A read that gets no
  // answer (a phone that just woke up has no network yet) changes nothing: the next one decides. Claiming still checks everything on the server.
  useVisiblePoll({ due: Boolean(secret && SECRET.test(secret) && !claimed && view && ['PENDING', 'CLAIMED'].includes(view.status)), id: secret, everyMs: 30_000,
    read: async stopped => {
      const current = generation.current;
      if (!secret) return;
      const result = await approvalHandoffView(secret);
      if (stopped() || current !== generation.current) return;
      if (result.ok) setView(result.value); else setError(result.code);
    } });
  // The previewed proposal enters the Canvas once per presented link, through the same validated restoration path as a claim.
  useEffect(() => {
    if (!preview || !available || claimed || previewed.current === generation.current) return;
    previewed.current = generation.current;
    restoreWorkflow(preview.workflow as SemanticWorkflow);
  }, [preview, available, claimed, restoreWorkflow]);
  // Once the proposal is applied, the server checks that the FloFi workflow hashes to exactly the proposal. KAN-126: only a workflow the claim or the run loaded is
  // sent; the previewed cards of a run no step of which waits for its owner yet (or a workflow this browser kept) are not it, and were refused as a mismatch.
  useEffect(() => {
    const current = generation.current;
    if (!secret || !claimed || !applicable || applying.current === current || view?.status === 'APPLIED' || state.workflow.revision === 0) return;
    applying.current = current;
    void markApprovalApplied(secret, state.workflow).then(result => {
      if (current !== generation.current) return;
      if (result.ok) setView(result.value); else setError(result.code);
    }).catch(() => { if (current === generation.current) setError('APPROVAL_UNAVAILABLE'); })
      .finally(() => { if (applying.current === current) applying.current = null; });
  }, [state.workflow, claimed, applicable, secret, view?.status]);

  async function run(action: () => Promise<void>, context?: 'sharing') {
    if (acting.current) return; acting.current = true; setBusy(true); setError(null);
    const current = generation.current;
    try { await action(); } catch (cause) {
      if (current === generation.current) reportError({
        error: cause instanceof Error && /^[A-Z][A-Z0-9_]{2,80}$/.test(cause.message) ? cause.message : 'WALLET_REQUEST_FAILED',
        sharingError: context === 'sharing',
      });
    }
    finally { acting.current = false; setBusy(false); }
  }
  const claim = (confirmedShare?: boolean) => run(async () => {
    const current = generation.current, claimant = proof.proven;
    // A displayed same-account default is verified again in the claim; a displayed unchecked box stays off until explicitly changed.
    const defaultShare = view?.sameAccount === true;
    const choice = confirmedShare ?? share ?? (defaultShare && view?.requesterKind === 'MCP_ACCOUNT' ? null : defaultShare);
    const result = recovery ?? unwrap(await claimApprovalHandoff(secret!, choice));
    if (current !== generation.current) return;
    if (automationChat && !result.view.automationOwner) throw new Error('APPROVAL_UNAVAILABLE');
    // BUILD-CHAT-E2E-001: a multi-step workflow's step is signed by the run's wallet of that step's own namespace.
    setView(result.view); setClaimed(true); setOrigin(result.origin ?? null); setClaimedBy(result.view.requesterKind === 'AUTOMATION_RULE' && result.view.executionPlan !== 'SEQUENTIAL' ? result.view.automationOwner ?? null : result.view.workflowRun?.stepWallet ?? claimant);
    const address = result.view.workflowRun?.stepDestinationWallet;
    setClaimedDestination(address && result.workflow ? { workflowId: result.workflow.workflowId, address } : null);
    // Reuse the existing validated workflow restoration path, which invalidates prior Review authority even if the hash is unchanged.
    // Simulation, Manifest Review and transaction signatures remain separate actions. A multi-step workflow may have no step to load yet
    // (the owner chooses how to authorize it, or the previous step has not reconciled).
    if (result.workflow) { restoreWorkflow(result.workflow as SemanticWorkflow); setApplicable(true); }
  });
  /** BUILD-CHAT-E2E-001: a run update. Only a loaded step (continue, start, resume) enters the editor; a status poll never does. */
  const onRunProposal = useCallback((proposal: ClaimedProposal) => {
    setView(proposal.view);
    if (proposal.workflow) {
      const address = proposal.view.workflowRun?.stepDestinationWallet;
      setClaimedDestination(address ? { workflowId: proposal.workflow.workflowId, address } : null);
      restoreWorkflow(proposal.workflow as SemanticWorkflow); setApplicable(true);
      setClaimedBy(proposal.view.workflowRun?.stepWallet ?? null);
    }
  }, [restoreWorkflow]);
  // A proven wallet loads an open proposal (or finishes an interrupted claim) without a further click: the proof was the owner's action and
  // the server still re-verifies the owner, the claim rule and the exact canonical workflow. Each wallet is tried once per link.
  const reloadable = view !== null && (view.status === 'PENDING' || view.status === 'CLAIMED' && view.claimedByYou);
  // An unresolved requester can be a delayed same-account session or a cross-site frame without the requester cookie.
  const needsSharingChoice = view?.requesterKind === 'MCP_ACCOUNT' && view.status === 'PENDING' && !view.sameAccount;
  const autoLoad = available && (!automationChat || Boolean(proof.connected)) && !claimed && !needsSharingChoice && !view!.claimedByAnotherWallet && (internal || !recovery && reloadable);
  useEffect(() => {
    if (!autoLoad || !allProven || busy) return;
    const key = `${generation.current}:${proven}:${secondProof.proven ?? ''}`;
    if (autoClaimed.current === key) return;
    autoClaimed.current = key;
    void claim();
  }, [autoLoad, allProven, busy, reload]);
  // The product ends a sign-in session whose wallet no longer matches the connected account (router store). When the server finds no
  // proven wallet, the session read here is stale: read it again, so the owner is asked to connect instead of seeing the old account.
  const { refresh: refreshProof } = proof, { refresh: refreshSecondProof } = secondProof;
  useEffect(() => {
    if (!error || !/^(EVM|SOLANA)_WALLET_PROOF_REQUIRED$/.test(error)) return;
    if (!automationChat || !claimed) setError(null);
    void refreshProof();
    void refreshSecondProof();
  }, [error, refreshProof, refreshSecondProof]);
  // Another wallet's claim is relative to the wallets proven when the proposal was read: after a new proof, read it again.
  const recheckFor = view?.claimedByAnotherWallet && proven ? proven : null;
  useEffect(() => {
    if (!recheckFor || !secret) return;
    const current = generation.current;
    if (REFERENCE.test(secret)) {
      void (sharingOnly ? appliedMcpApprovalView(secret).then(result => {
        if (current === generation.current && result.ok) setView(result.value);
      }) : resumeApprovalHandoff(secret).then(async result => {
        if (current !== generation.current) return;
        if (result.ok) { setRecovery(result.value); setView(result.value.view); return; }
        const applied = await appliedMcpApprovalView(secret);
        if (current === generation.current && applied.ok) setView(applied.value);
      })).catch(() => undefined);
      return;
    }
    if (!SECRET.test(secret)) return;
    void approvalHandoffView(secret).then(result => { if (current === generation.current && result.ok) setView(result.value); }).catch(() => undefined);
  }, [recheckFor, secret, sharingOnly]);
  // A proposal waiting for the sharing choice was read before this browser proved a wallet. Read it again once one is proven: another wallet
  // may have taken it meanwhile (reported at once, as an automatic load would), and a delayed same-account session may have resolved since.
  const sharingRecheckFor = needsSharingChoice && allProven && secret && SECRET.test(secret) ? `${allProven}:${secondProof.proven ?? ''}` : null;
  useEffect(() => {
    if (!sharingRecheckFor || !secret) return;
    const current = generation.current;
    void approvalHandoffView(secret).then(result => {
      if (current !== generation.current) return;
      if (result.ok) setView(result.value); else setError(result.code);
    }).catch(() => undefined);
  }, [sharingRecheckFor, secret]);
  // A proposal already applied for this wallet is restored only when its owner chooses to.
  const recoverable = !internal && !claimed && (recovery !== null || secret !== null && SECRET.test(secret) && view?.status === 'APPLIED' && view.claimedByYou);
  const loaded = claimed && view?.status === 'APPLIED';
  // P09: one plain link beside whichever action asks for a wallet, until the proposal is loaded. It carries no part of this page's own link: the tab keeps that.
  const signIn = signInOffered && !loaded && <a className="secondary" href="/login?returnTo=%2Fapprove">{tr('Sign in to use your FloFi wallet')}</a>;
  const loadedFor = loaded ? claimedBy : null;
  const automationId = loaded && view.requesterKind === 'AUTOMATION_RULE' && !automationRun ? view.approvalId : null;
  useEffect(() => { onAutomationId?.(automationId); return () => onAutomationId?.(null); }, [automationId, onAutomationId]);
  const shownOrigin = loaded ? origin : null;
  useEffect(() => { onAutomationOrigin?.(shownOrigin); return () => onAutomationOrigin?.(null); }, [shownOrigin, onAutomationOrigin]);
  const blocked = available && !loaded;
  useEffect(() => {
    onGateChange?.(blocked);
    return () => onGateChange?.(false);
  }, [blocked, onGateChange]);
  const appliedDeveloper = view?.requesterKind === 'DEVELOPER_PROJECT' && view.fundsClass === 'REAL_FUNDS'
    && view.status === 'APPLIED' && view.claimedByYou;
  const appliedMcp = view?.requesterKind === 'MCP_ACCOUNT' && view.status === 'APPLIED' && (view.receiptConsentAllowed === true
    || view.claimedByYou && Boolean(proven) && (view.sameAccount || view.statusShared));
  const mcpSharingUnavailable = view?.requesterKind === 'MCP_ACCOUNT' && (claimed && view.status === 'CLAIMED' || view.status === 'APPLIED' && !appliedMcp);
  const persistedShare = Boolean(appliedMcp || view?.claimedByYou || claimed);
  const sharing = persistedShare ? view?.statusShared === true : share ?? view?.sameAccount === true;
  const toggleShare = (next: boolean) => {
    if (!persistedShare) { setShare(next); return; }
    void run(async () => {
      const current = generation.current;
      const result = appliedMcp ? await setAppliedMcpSharing(view.approvalId, next)
        : appliedDeveloper ? await setAppliedDeveloperSharing(view.approvalId, next)
          : secret && !recovery ? await setApprovalSharing(secret, next) : null;
      if (result && current === generation.current) {
        const { statusShared } = unwrap(result);
        setView(v => v && { ...v, statusShared });
        setRecovery(r => r && { ...r, view: { ...r.view, statusShared } });
      }
    }, 'sharing');
  };
  /** `declinedFrom`: set by "Reject request" only (who sent it, '' unnamed); every other close shows "Approval closed". */
  const close = (declined: string | null = null) => {
    generation.current++;
    try { sessionStorage.removeItem(STORAGE_KEY); sessionStorage.removeItem(RECOVERY_KEY); } catch { /* tab only */ }
    setClosed(true); setSecret(null); setView(null); setPreview(null); setClaimed(false); setClaimedBy(null); setDeclinedFrom(declined);
  };
  // V2-MCP-APPROVAL-UX-003: the signing card's "Reject request" is this close, said as what it is: nothing is signed and this tab forgets the
  // link. FloFi has no decline the requesting app is told about, so the page never claims that it was told. It exists only where that is
  // true (MCP review): a request still PENDING that this tab has not claimed, with no claim, apply, run or recovery in flight. Once claimed
  // or APPLIED the request never "expires by itself" (handoff-store `lapsed`), the requester can read it as loaded, and a run's own wallet
  // requests (grant, batch, user operation) do not show as a live execution, so there the card offers no Reject, as "Close approval" never was.
  // Nor while a proven wallet's automatic load is about to claim it (MCP review: the claim would land after the rejection), nor once this tab
  // learned the server moved on (a HANDOFF_* refusal: another tab or wallet claimed it) — its view may still read PENDING until the next poll.
  const declinable = available && !claimed && !busy && !recoverable && recovery === null && view?.status === 'PENDING' && !view.workflowRun
    && !(autoLoad && allProven) && !(error && /^HANDOFF_/.test(error));
  // An MCP client or a FloFi conversation (Telegram, WhatsApp) is an AI requester; a developer app or the owner's own Editor is not.
  const agentRequest = view?.requesterKind === 'MCP_ACCOUNT' || view?.requesterKind === 'CHANNEL_CONVERSATION';
  useEffect(() => {
    onSigningCardChange?.({ declinable, agentRequest });
    return () => onSigningCardChange?.({ declinable: false, agentRequest: false });
  }, [declinable, agentRequest, onSigningCardChange]);
  // A developer project's name is unverified: the rejected page does not repeat it.
  const declineName = view?.developerProjectId ? '' : view?.clientName ?? '';
  useEffect(() => {
    const decline = () => { if (declinable && !acting.current && applying.current === null) close(declineName); };
    window.addEventListener(APPROVAL_DECLINE_EVENT, decline);
    return () => window.removeEventListener(APPROVAL_DECLINE_EVENT, decline);
  });
  useEffect(() => { onClaimedWallet?.(loadedFor); }, [loadedFor, onClaimedWallet]);
  useEffect(() => () => onClaimedWallet?.(null), [onClaimedWallet]);
  useEffect(() => { onClaimedDestination?.(loaded ? claimedDestination : null); }, [loaded, claimedDestination, onClaimedDestination]);
  useEffect(() => () => onClaimedDestination?.(null), [onClaimedDestination]);

  // BUILD-DEVELOPER-001: who sent the link, where the page knows it (the resolved proposal, else the link's own tag). Only the wording
  // follows it; the route states, their headings and every check are the same for every requester.
  const fromApp = view ? view.requesterKind === 'DEVELOPER_PROJECT' : secret?.startsWith(DEVELOPER_LINK_PREFIX) === true;
  // BUILD-AUTOMATION-001: a proposal the owner's own automation prepared, opened from FloFi → Automations.
  const fromAutomation = view ? view.requesterKind === 'AUTOMATION_RULE' : secret?.startsWith(AUTOMATION_LINK_PREFIX) === true;
  // BUILD-FLOFI-UNIVERSAL-SINGLE-AUTH-MAINNET-001: a workflow the owner started from their own Editor ("Run workflow").
  const fromEditor = view ? view.requesterKind === 'EDITOR_SESSION' : secret?.startsWith(EDITOR_LINK_PREFIX) === true;
  // The standalone automation route waits for its applied workflow. Embedded callers retain their own presentation.
  useEffect(() => { if (!bitcoinSale && !onAutomationChange && fromAutomation && surface === 'signing') onSurfaceChange?.('canvas'); }, [bitcoinSale, fromAutomation, surface, onSurfaceChange, onAutomationChange]);
  if (closed && declinedFrom !== null) return <McpRouteState label="Approval" title="Request rejected" description={declinedFrom
    ? tr('No transaction was signed. This tab forgot the request; {0} is not told automatically, and an unused request expires by itself.', declinedFrom)
    : 'No transaction was signed. This tab forgot the request, and an unused request expires by itself.'}/>;
  if (closed) return <McpRouteState label="Approval" title="Approval closed" description={fromAutomation
    ? 'Closing this page grants no transaction authority. While the proposal is still waiting for you, open it again from FloFi → Automations.'
    : 'Return to the conversation that sent you here. Closing this page grants no transaction authority. You can reopen an unused link; ask for a new link if it has expired.'}/>;
  if (!resolved) return <McpRouteState label="Approval" title={tr("Opening your approval")} loading
    description={fromAutomation ? 'Getting the proposal your automation prepared…' : fromEditor ? 'Getting the workflow you started in the Editor…'
      : fromApp ? 'Getting the proposal from the app that sent you this link…' : 'Getting the proposal from your connected assistant…'}/>;
  if (sharingOnly) {
    const text = (en: string, pt: string) => language === 'PT' ? pt : en;
    const title = text('Receipt sharing', 'Compartilhamento do recibo');
    if (!view) return <McpRouteState label={title} title={title}
      description={text('Open this link in the browser you used to connect FloFi to your assistant.', 'Abra este link no navegador em que você conectou a FloFi ao seu assistente.')}/>;
    return <McpRoutePage label={title} centered><section className="workspace-empty mcp-route-state">
      <h1>{title}</h1>
      <p>{text('Choose whether the requesting conversation can read this operation’s status and receipt.', 'Escolha se a conversa de origem pode consultar o status e o recibo desta operação.')}</p>
      {!appliedMcp && <WalletProof namespace={view.walletNamespace} proof={proof}/>}
      {!appliedMcp && proven && view.claimedByAnotherWallet && <button type="button" className="secondary" disabled={proof.busy}
        onClick={() => void (view.walletNamespace === 'solana' ? proof.proveSolana(true) : proof.proveEvm(true))}>{tr('Use another wallet')}</button>}
      <label className="approval-share"><input type="checkbox" disabled={busy || !appliedMcp} checked={view.statusShared}
        onChange={event => toggleShare(event.target.checked)}/>{tr('Share status and evidence with {0}', view.clientName)}</label>
      {(error || proof.error) && <p role="alert">{error ? tr('Sharing status unconfirmed. Reload to check who has access.') : tr(walletProofMessage(proof.error!, view.walletNamespace))}</p>}
    </section></McpRoutePage>;
  }
  if (!view && error && /^APPROVAL_(EXPIRED|REVOKED|SUPERSEDED|STALE)$/.test(error)) return <McpRouteState label="Approval"
    title="This approval is no longer available" description={fromAutomation ? 'Open the proposal again from FloFi → Automations if it is still waiting for you.'
      : 'Return to the conversation that sent this link and ask for a new proposal.'}/>;
  if (!secret || !view) return <><McpRouteState label="Approval" title={tr(fromAutomation ? 'Open this proposal from FloFi Automations' : 'Open this link from your assistant')}
    description={fromAutomation ? 'Open the proposal again from FloFi → Automations: FloFi prepares a fresh approval each time you open it.'
      : fromApp ? 'Open the FloFi approval link again from the app that sent it. If the link has expired, ask that app for a new one.'
      : error === 'APPROVAL_ACCOUNT_REQUIRED' ? 'Open this link in the browser used to connect FloFi to ChatGPT or Claude. For another browser or a mobile wallet, use the FloFi panel’s wallet action.'
      : 'Open the FloFi approval link from ChatGPT, Claude, WhatsApp or Telegram. If the link has expired, ask for a new one.'}/>
      {error && <div className="approval-page"><p role="alert">{tr(approvalNotice(error, fromApp))}</p><button type="button" onClick={() => setReload(n => n + 1)}>{tr('Try again')}</button></div>}</>;
  // BUILD-FLOFI-MAINNET-PRODUCT-001: a proposal prepared for a test network before FloFi became Mainnet-only is never loaded or signed, and never
  // moved to a mainnet on the owner's behalf: the owner asks for a new mainnet proposal, or builds it in FloFi.
  if (view.refusal === TEST_NETWORK_NOT_AVAILABLE) {
    const keys = [...new Set(view.steps.flatMap(s => [s.network, s.destinationNetwork]).filter((n): n is NonNullable<typeof n> => Boolean(n)))];
    const tests = keys.map(key => networkIdentity(key)).filter((n): n is NonNullable<typeof n> => n?.environment === 'TESTNET');
    const mainnets = [...new Set(tests.map(n => mainnetCounterpart(n.key)?.name).filter((n): n is string => Boolean(n)))];
    return <McpRouteState label="Approval" title={tr('This proposal uses a test network')} description={tr('It was prepared for {0}. FloFi now runs on mainnets only, with real funds, so nothing was loaded or authorized. Ask {1} for a new proposal on {2}, or build it yourself in FloFi.',
      tests.map(n => n.name).join(', ') || tr('a test network'), view.clientName, mainnets.join(' / ') || tr('a mainnet'))}/>;
  }
  if (!available) return <McpRouteState label="Approval" title={tr("This approval is no longer available")}
    description={fromAutomation ? 'Open the proposal again from FloFi → Automations if it is still waiting for you.'
      : fromEditor ? 'Build the workflow again in the FloFi Editor and choose Run workflow.'
      : fromApp ? 'Ask the app that sent this link to prepare a new FloFi approval link.' : 'Ask your connected assistant to prepare a new FloFi approval link.'}/>;
  if (!slot && !automationChat) return null;
  const real = view.fundsClass === 'REAL_FUNDS', shown = error;
  // Wallet F: a proof failure is explained in words; a claim refusal keeps its own texts.
  const proofText = proof.error ? walletProofMessage(proof.error, view.walletNamespace) : secondProof.error ? walletProofMessage(secondProof.error, otherNamespace) : null;
  const errorText = sharingError ? 'Sharing status unconfirmed. Reload to check who has access.'
    : shown ? approvalNotice(shown, fromApp) : proofText;
  const prove = () => void (view.walletNamespace === 'solana' ? proof.proveSolana(true) : proof.proveEvm(true));
  const facts = <dl className="approval-facts">
    <div><dt>{tr("Network")}</dt><dd>{tr(view.networkEnvironment === 'MAINNET' ? 'Mainnet' : 'Public testnet')} · {tr([...new Set(view.steps.flatMap(s => [s.network, s.destinationNetwork].filter(Boolean)))].join(' → '))}</dd></div>
    <div><dt>{tr("Funds")}</dt><dd>{tr(real ? 'Real funds' : 'Test funds')}</dd></div>
    <div><dt>{tr("Approval status")}</dt><dd>{tr(STATUS_TEXT[view.status] ?? view.status)}</dd></div>
    <div><dt>{tr("Workflow hash")}</dt><dd><code>{view.workflowHash}</code></dd></div>
  </dl>;
  if (automationChat) {
    if (ready) return null;
    const mismatch = !proof.connected && proven || view.claimedByAnotherWallet || error === 'AUTOMATION_OWNER_MISMATCH' || claimed && !ownerPresent;
    if (!mismatch && !errorText && (busy || claimed && exact || proof.checking))
      return <McpRouteState label="Approval" title={tr('Opening your approval')} loading description="Getting the proposal your automation prepared…"/>;
    return <section className="approval-notice" aria-label={tr('Automation workflow')}>
      {(!proven || proof.connected) && <WalletProof namespace={view.walletNamespace} proof={proof}/>}
      {errorText && <p role="alert">{tr(errorText, shown ?? '')}</p>}
      {mismatch && proven && <button type="button" className="secondary" disabled={proof.busy} onClick={prove}>{tr(proof.connected ? 'Use another wallet' : view.walletNamespace === 'solana' ? 'Connect Solana wallet and prove ownership' : 'Connect wallet and prove ownership')}</button>}
      {signIn && (!proven || mismatch) && <div className="approval-actions">{signIn}</div>}
      {!mismatch && (error || claimed && !exact) && <button type="button" disabled={busy || !proven} onClick={() => void (claimed && exact && secret
        ? run(async () => { const current = generation.current, result = unwrap(await markApprovalApplied(secret, state.workflow)); if (current === generation.current) setView(result); })
        : claim())}>{tr('Retry loading proposal')}</button>}
    </section>;
  }
  if (!slot) return null;
  if (internal) return createPortal(<section className="approval-notice automation-workflow-entry" aria-label={tr('Automation workflow')} data-approval-state={loaded ? 'loaded' : 'waiting'}>
    <p>{tr('Prepared by your FloFi automation. Simulate and review before executing.')}</p>
    {!claimed && <WalletProof namespace={view.walletNamespace} proof={proof}/>}
    {busy && <p role="status">{tr('Loading your exact automation workflow…')}</p>}
    {errorText && <p role="alert">{tr(errorText, shown ?? '')}</p>}
    {error && <button type="button" disabled={busy || !proven} onClick={() => void claim()}>{tr('Retry loading proposal')}</button>}
    <details><summary>{tr('Automation provenance')}</summary>{facts}</details>
  </section>, slot);
  const fullLink = secret && SECRET.test(secret) ? `${window.location.origin}/approve#${secret}` : null;
  const links = fullLink ? walletDeepLinks(fullLink, window.location.origin) : null;
  const wrongWallet = Boolean(proven && error && CLAIM_TEXT[error] && !NOT_THE_WALLET.has(error) && !claimed);
  const bitcoin = loaded && ownerPresent && view.steps.length === 1 && view.steps[0]?.network === 'bitcoin' &&
    savedWorkflowHash(state.workflow as SemanticWorkflow) === view.workflowHash
    ? (state.workflow as SemanticWorkflow).nodes.map(bitcoinPaymentsOf).find(Boolean) : null;
  // BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION: one Bitcoin-origin conversion runs in the Bridge from Bitcoin panel, locked to the reviewed node and bound to
  // this approval; its connected destination wallet is the wallet of that network proven on this page.
  const bitcoinBridge = loaded && ownerPresent && view.steps.length === 1 && view.steps[0]?.network === 'bitcoin' && view.steps[0]?.action === 'bridge' &&
    savedWorkflowHash(state.workflow as SemanticWorkflow) === view.workflowHash
    ? (() => { const nodes = (state.workflow as SemanticWorkflow).nodes.filter(isBitcoinOriginBridgeNode);
      try { return nodes.length === 1 ? readBitcoinOriginBridge(nodes[0]!) : null; } catch { return null; } })() : null;
  const provenWallets = { eip155: view.walletNamespace === 'eip155' ? proven : otherNamespace === 'eip155' ? secondProof.proven : null,
    solana: view.walletNamespace === 'solana' ? proven : otherNamespace === 'solana' ? secondProof.proven : null };
  // BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION (P06): a sequence's first step is a Bitcoin-origin conversion. Its delivery funds the next step, so it goes to
  // the run's own wallet of the destination network (the server re-checks the step and that wallet before binding the run).
  const runStepBridge = !bitcoinBridge && loaded && view.workflowRun?.step?.index === 0 && (state.workflow as SemanticWorkflow).nodes.length === 1
    ? (() => { const node = (state.workflow as SemanticWorkflow).nodes[0]!;
      try { return isBitcoinOriginBridgeNode(node) ? readBitcoinOriginBridge(node) : null; } catch { return null; } })() : null;
  const runWallet = view.workflowRun?.stepDestinationWallet ?? view.workflowRun?.stepWallet ?? null;
  const runWallets = runStepBridge ? runStepBridge.destinationChain.startsWith('solana:') ? { eip155: null, solana: runWallet } : { eip155: runWallet, solana: null } : null;
  const networks = [...new Set(view.steps.flatMap(s => [s.network, s.destinationNetwork].filter(Boolean)))].join(' → ');
  let message: ReactNode;
  const notice = APPROVAL_NOTICE[approvalNoticePhase(execution, view.workflowRun?.run)];
  if (loaded) message = <p role="status">{recovery ? tr('Proposal restored for its proven owner. Run a fresh simulation before approval. Existing runs remain available in Your runs; reconcile an interrupted run before starting again.')
    : <><strong>{tr(notice[0])}</strong> {tr(notice[1])}</>}</p>;
  // KAN-126: the run waits for its owner's choice, which its own panel below asks for: nothing is loading.
  else if (claimed && !busy && !applicable && view.workflowRun) message = null;
  else if (claimed || busy) message = <p role="status"><strong>{tr("Nothing is authorized yet.")}</strong> {tr('Loading your exact proposal…')}</p>;
  else if (recoverable) message = <p><strong>{tr("Nothing is authorized yet.")}</strong>{tr(" This proposal is already in a FloFi workflow for your wallet. Restore it to continue. An interrupted run stays in Your runs: reconcile it before starting again.")}</p>;
  else if (view.claimedByAnotherWallet) message = <p><strong>{tr("Nothing is authorized yet.")}</strong>{tr(" Another wallet already opened this proposal. If it was yours, connect that wallet; otherwise ask for a new proposal.")}</p>;
  else if (needsSharingChoice && allProven) message = <p>{language === 'PT' ? 'Escolha se este chat pode consultar o status e o recibo da operação.' : 'Choose whether this chat can read the operation status and receipt.'}</p>;
  else message = <p><strong>{tr("Nothing is authorized yet.")}</strong>{tr(" Connect your wallet to load this proposal for a fresh simulation and your signature.")}</p>;
  return createPortal(<section className="approval-notice approval-compact" data-surface={surface} aria-label={tr('Proposal from {0}', view.clientName)} data-approval-state={loaded ? 'loaded' : recoverable ? 'recoverable' : 'waiting'}>
    <div className="approval-notice-row">
      <p className="approval-notice-source"><svg className="approval-notice-icon" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8"
        strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="4" y="8" width="16" height="11" rx="3"/><path d="M12 4v4M9 13h.01M15 13h.01"/></svg>
        <span className="eyebrow">{tr(view.developerProjectId ? 'Request sent by {0} (unverified project name)' : 'Request sent by {0}', view.clientName)}</span>
        {origin && <span className="approval-network" data-automation-reference="approval">{origin.name} · {occurrenceDate(origin, language)}</span>}
        <span className="status-badge info" aria-label={tr("Approval status")}>{tr(STATUS_TEXT[view.status] ?? view.status)}</span>
        <span className="approval-network">{tr(view.networkEnvironment === 'MAINNET' ? 'Mainnet' : 'Public testnet')} · {tr(networks)}{real ? <> · <strong>{tr('Real funds')}</strong></> : null}</span></p>
      {message}
      <div className="approval-actions">
        {!loaded && !claimed && <WalletProof namespace={view.walletNamespace} proof={proof}/>}
        {!loaded && !claimed && otherNamespace && <WalletProof namespace={otherNamespace} proof={secondProof}/>}
        {wrongWallet && <button type="button" className="secondary" disabled={proof.busy} onClick={prove}>{tr('Use another wallet')}</button>}
        {!claimed && (!allProven || wrongWallet) && signIn}
        {recoverable && allProven && <button type="button" className="primary" disabled={busy} onClick={() => void claim()}>{tr('Restore proposal')}</button>}
        {error && !needsSharingChoice && !wrongWallet && !loaded && proven && !recoverable && <button type="button" className="secondary" disabled={busy} onClick={() => void (claimed && applicable
          ? run(async () => { const current = generation.current, result = unwrap(await markApprovalApplied(secret!, state.workflow)); if (current === generation.current) setView(result); })
          : claim())}>{tr('Retry loading proposal')}</button>}
        {!claimed && <button type="button" className="quiet" data-close-approval="" disabled={busy} onClick={() => close()}>{tr('Close approval')}</button>}
        {loaded && view.returnTarget && <a className="secondary" href={view.returnTarget} referrerPolicy="no-referrer">
          {tr('Return to {0}', new URL(view.returnTarget).hostname)}
        </a>}
      </div>
    </div>
    {errorText && <p className="error-banner" role="alert">{tr(errorText, shown ?? '')}</p>}
    {otherNamespace && !claimed && <p className="muted">{tr('This workflow uses an EVM wallet and a Solana wallet: both must be proven before it starts.')}</p>}
    {bitcoin && <BitcoinChatCard key={view.approvalId} locked handoffId={view.approvalId}
      request={{ intent: 'SEND', ...bitcoinSendRequest(bitcoin) }}/>}
    {bitcoinBridge && <ApprovalBitcoinBridge key={view.approvalId} approvalId={view.approvalId} bridge={bitcoinBridge} wallets={provenWallets}/>}
    {runStepBridge && runWallets && <ApprovalBitcoinBridge key={`${view.approvalId}:step0`} approvalId={view.approvalId} bridge={runStepBridge} wallets={runWallets}/>}
    {view.workflowRun && <WorkflowRunPanel claim={view.workflowRun} approvalId={view.approvalId} secret={secret && SECRET.test(secret) ? secret : null} statusShared={view.statusShared}
      onProposal={onRunProposal} onError={setError}/>}
    {!fromAutomation && !fromEditor && <label className="approval-share"><input type="checkbox" disabled={busy || mcpSharingUnavailable || Boolean(recovery && !appliedDeveloper && !appliedMcp)} checked={sharing}
      onChange={e => toggleShare(e.target.checked)}/>{tr("Share status and evidence with {0}", view.clientName)}</label>}
    {needsSharingChoice && allProven && <button type="button" className="primary"
      disabled={busy || !available || Boolean(error && /^HANDOFF_(NOT_FOUND|ALREADY_CLAIMED|STALE)$/.test(error))} onClick={() => void claim(sharing)}>
      {language === 'PT' ? 'Continuar para a revisão' : 'Continue to review'}</button>}
    <details className="approval-details"><summary>{tr('Proposal details')}</summary>
      {facts}
      {view.developerProjectId && <p className="muted">{tr('Developer project ID')} <code>{view.developerProjectId}</code></p>}
      <p className="muted approval-ai">{view.requesterKind === 'DEVELOPER_PROJECT'
        ? tr("Created by {0}, a third-party app registered with FloFi, not by FloFi. It is not financial advice; you decide, and only your wallet can sign.", view.clientName)
        : automationRun ? tr('Prepared by your FloFi automation. Simulate and review before executing.')
        : fromEditor ? tr('Started by you from the FloFi Editor. It is not financial advice; you decide, and only your wallet can sign.')
        : tr("Proposed with an AI assistant from your conversation. It is not financial advice; you decide, and only your wallet can sign.")}</p>
      {(view.summary || view.explanation.length > 0) && <details><summary>{tr('Technical explanation')}</summary>
        {view.summary && <p className="approval-summary">{tr(view.summary)}</p>}
        {view.explanation.length > 0 && <ul className="approval-explanation">{view.explanation.map((line, i) => <li key={i}>{tr(line)}</li>)}</ul>}
      </details>}
    </details>
    {/* BUILD-FLOFI-UNIVERSAL-CHANNEL-EXECUTION-PARITY-001 (incidents 2 and 11): a wallet deep link opens THIS page in the wallet's own browser; it is
        never itself a signature request (some wallets open their home screen instead, losing the private link), and it is worded in the page's
        language like everything around it. */}
    {!claimed && !recovery && links && <details className="approval-mobile"><summary>{tr('Open with a mobile wallet')}</summary>
      <p>{tr('This opens FloFi inside your wallet app\'s browser. A sign-in message proves ownership; it never approves spending. Your wallet asks for a signature only after you check the fresh simulation and choose Authorize in wallet.')}</p>
      <div className="approval-actions">{view.walletNamespace === 'eip155' && <a className="primary" href={links.metamask} rel="noreferrer">{tr('Open FloFi in MetaMask')}</a>}
        {view.walletNamespace === 'solana' && <a href={links.phantom} rel="noreferrer" target="_blank">{tr('Open FloFi in Phantom')}</a>}
        <button type="button" onClick={() => void run(async () => { await navigator.clipboard.writeText(fullLink!).catch(() => { throw new Error('APPROVAL_LINK_NOT_COPIED'); }); setCopied(true); })}>{tr('Copy approval link')}</button></div>
      <p>{copied ? `${tr('Link copied.')} ` : ''}{tr('If your wallet app opens without this proposal, paste the copied link into its browser. Keep this link private.')}</p>
      <input aria-label={tr('Private approval link')} readOnly value={fullLink!}/>
    </details>}
  </section>, slot);
}
