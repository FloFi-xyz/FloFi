// SPDX-License-Identifier: AGPL-3.0-only
'use server';
/**
 * BUILD-MCP-002 → BUILD-DEVELOPER-001: server actions of `/approve`, the FloFi-controlled page where an external proposal meets its
 * owner — for every requester kind this deployment serves (`src/server/approval-surface.ts`), not only MCP.
 *
 * The browser holds the approval secret (from the URL fragment, never sent in a URL to any server). It may SEE the proposal. To
 * CLAIM it, the browser must hold a proven wallet session of the namespace the workflow needs (EIP-4361 or Sign-In With Solana,
 * verified server-side from HttpOnly cookies — never a client-supplied address) that the requester's claim rule accepts. The server
 * re-composes the stored strategy with the current engine, requires the same workflow hash and re-evaluates deployment and policy;
 * the result is the same authoring command the FloFi chat would produce, which then enters FloFi's existing proposal → flow → Review
 * → signature path. These actions only read this request's cookies and delegate to the shared platform (`src/platform/approve.ts`).
 * BUILD-AUTOMATION-001: on the remote runtime (production: Vercel → Railway API) an automation link (`flofi_auhs_`) is served by the
 * API, which holds the automation state and keys: the same platform functions, called there with the wallets this request proved
 * (`server/automation-operation.ts`); PR #72's recovery of an applied proposal falls back to the API there. Every other link is unchanged.
 */
import { cookies } from 'next/headers';
import { after } from 'next/server';
import { developerApprovalChanged } from '../developer/dispatch';
import { applyApproval, claimApproval, openBrowserApproval, previewApproval, resumeApproval, shareAppliedDeveloperApproval, shareApproval, viewApproval, workflowRunAuthorize, workflowRunCancel, workflowRunClaimed,
  workflowRunContinue, workflowRunResume, workflowRunReview, workflowRunStart, workflowRunStatus, type ApprovalPreview, type ApprovalView,
  type ApprovalSurface, type ClaimedProposal } from '../platform/index';
import { shareAppliedMcpApproval, viewAppliedMcpApproval, workflowRunUserFundedAuthorize, workflowRunUserFundedConsent, workflowRunUserFundedDecline, workflowRunUserFundedPermit, workflowRunUserFundedUpgrade, workflowRunUserFundedPrepare,
  workflowRunUserFundedRenew, workflowRunUserFundedReport, workflowRunUserFundedStart, workflowRunUserFundedWalletRefused, workflowRunUserFundedWalletRejected } from '../platform/approve';
import type { PreparedGroupView } from '../workflow-runs/service';
import { canvasWorkflowOfStrategy } from '../editor/workflow-strategy';
import type { WalletWorkflowReviewView } from '../delegation/views';
import { approvalSurface } from '../server/approval-surface';
import { remoteApproval, remoteAutomationApproval, remoteAutomationRecovery } from '../server/automation-operation';
import { currentWalletPrincipals } from '../server/session-principal';

type Result<T> = { ok: true; value: T } | { ok: false; code: string };
const CODE = /^[A-Z][A-Z0-9_]{2,80}$/;
const failure = (cause: unknown): { ok: false; code: string } => ({ ok: false, code: cause instanceof Error && CODE.test(cause.message) ? cause.message : 'APPROVAL_FAILED' });
async function surface() {
  const jar = await cookies();
  return approvalSurface(process.env, name => jar.get(name)?.value);
}
/**
 * BUILD-DEVELOPER-001: after a transition, a developer approval's webhook events are derived and its project's notifications delivered
 * (a no-op for every other link). It runs after the response and never changes the transition.
 */
const notify = (secret: string) => after(() => developerApprovalChanged(process.env, secret).catch(() => undefined));

export async function openBrowserApprovalHandoff(approvalId: string): Promise<Result<{ approvalUrl: string }>> {
  try { return { ok: true, value: await openBrowserApproval(await surface(), approvalId, process.env.FLOFI_PUBLIC_ORIGIN!) }; }
  catch (cause) { return failure(cause); }
}
export async function resumeApprovalHandoff(approvalId: string): Promise<Result<ClaimedProposal>> {
  try { return { ok: true, value: await resumeApproval(await surface(), approvalId, await currentWalletPrincipals()) }; }
  catch (cause) {
    // BUILD-AUTOMATION-001: on the remote runtime an automation proposal's profile is the API's. The id names no kind, so a recovery this
    // deployment cannot resolve is asked of the API, with the wallets this request proved; otherwise this deployment's refusal stands.
    if (remoteAutomationRecovery()) { try { return { ok: true, value: await remoteApproval<ClaimedProposal>('resume', [approvalId]) }; } catch { /* refused there too */ } }
    return failure(cause);
  }
}

/** A recurring operation's view with its workflow run, which this server operates, once its owner claimed it. The API's own answer stands for everything else. */
async function withRun(view: ApprovalView): Promise<ClaimedProposal['view']> {
  if (view.executionPlan !== 'SEQUENTIAL' || !['CLAIMED', 'APPLIED'].includes(view.status) || !view.claimedByYou) return view;
  const { view: { workflowRun } } = await workflowRunStatus(await surface(), view.approvalId, await currentWalletPrincipals());
  return workflowRun ? { ...view, workflowRun } : view;
}
/** The proposal behind a secret, re-verified now. Seeing it grants nothing. */
export async function approvalHandoffView(secret: string): Promise<Result<ClaimedProposal['view']>> {
  try {
    if (remoteAutomationApproval(secret)) return { ok: true, value: await withRun(await remoteApproval<ApprovalView>('view', [secret])) };
    return { ok: true, value: await viewApproval(await surface(), secret, await currentWalletPrincipals()) };
  } catch (cause) { return failure(cause); }
}

/**
 * BUILD-FLOFI-UX-UI-002: an open proposal's canonical workflow, re-verified now, so FloFi can show it on the normal Canvas while the owner
 * connects a wallet. Seeing it grants nothing; it is not the claim. An automation link's state lives on the remote runtime's API, so its
 * proposal keeps loading after the owner's proof, as before.
 */
export async function approvalHandoffPreview(secret: string): Promise<Result<ApprovalPreview>> {
  try {
    if (remoteAutomationApproval(secret)) return { ok: false, code: 'APPROVAL_PREVIEW_UNAVAILABLE' };
    const preview = await previewApproval(await surface(), secret);
    // BUILD-FLOFI-UNIVERSAL-WORKFLOW-002 (Chat → Canvas): a multi-step proposal opens in the Canvas as ONE workflow when the Canvas reads it
    // back to exactly the proposal's canonical hash; otherwise the first step is shown, as before.
    const canvas = preview.sequence ? canvasWorkflowOfStrategy(preview.sequence.strategy, { exactLast: preview.sequence.funding === true }) : null;
    return { ok: true, value: canvas?.ok && canvas.workflowHash === preview.sequence?.workflowHash ? { ...preview, workflow: canvas.workflow } : preview };
  } catch (cause) { return failure(cause); }
}

/**
 * Claims the proposal for the wallet this browser proved (the namespace the workflow needs) and returns the re-composed authoring
 * command. `share` is the owner's choice to let the requester see the status of runs started from it.
 */
export async function claimApprovalHandoff(secret: string, share: boolean | null): Promise<Result<ClaimedProposal>> {
  try {
    if (remoteAutomationApproval(secret)) {
      const claimed = await remoteApproval<ClaimedProposal>('claim', [secret, share === true]);
      // The API recorded the run of a recurring operation; this server starts it and loads its first step.
      if (claimed.view.executionPlan !== 'SEQUENTIAL') return { ok: true, value: claimed };
      const started = await workflowRunClaimed(await surface(), claimed.view.approvalId, await currentWalletPrincipals());
      // KAN-146: where it came from is the API's to say, in the claim it proved.
      return { ok: true, value: { ...started, ...claimed.origin ? { origin: claimed.origin } : {} } };
    }
    const value = await claimApproval(await surface(), secret, await currentWalletPrincipals(), share === null ? null : share === true);
    notify(secret); return { ok: true, value };
  } catch (cause) { return failure(cause); }
}

/**
 * The claimant applied the proposal: the workflow now in its FloFi editor must hash (canonically, on the server) to exactly the
 * proposal's workflow hash. Anything else — an edit, another proposal — is a mismatch and the handoff stays CLAIMED.
 */
export async function markApprovalApplied(secret: string, workflow: unknown): Promise<Result<ApprovalView>> {
  try {
    if (remoteAutomationApproval(secret)) return { ok: true, value: await withRun(await remoteApproval<ApprovalView>('apply', [secret, workflow])) };
    const value = await applyApproval(await surface(), secret, await currentWalletPrincipals(), workflow);
    notify(secret); return { ok: true, value };
  } catch (cause) { return failure(cause); }
}

/** The claimant turns status sharing with the requester on or off. */
export async function setApprovalSharing(secret: string, share: boolean): Promise<Result<{ statusShared: boolean }>> {
  try {
    if (remoteAutomationApproval(secret)) return { ok: true, value: await remoteApproval<{ statusShared: boolean }>('share', [secret, share === true]) };
    const value = await shareApproval(await surface(), secret, await currentWalletPrincipals(), share === true); notify(secret); return { ok: true, value };
  } catch (cause) { return failure(cause); }
}

// ── BUILD-CHAT-E2E-001: a multi-step approval's workflow run, for the wallets this browser proved (never a client-supplied address) ──────
const runAction = async <T>(work: (approvals: ApprovalSurface, wallets: Awaited<ReturnType<typeof currentWalletPrincipals>>) => Promise<T>): Promise<Result<T>> => {
  try {
    return { ok: true, value: await work(await surface(), await currentWalletPrincipals()) };
  } catch (cause) { return failure(cause); }
};

export async function setAppliedDeveloperSharing(approvalId: string, share: boolean): Promise<Result<{ statusShared: boolean }>> {
  return runAction((s, w) => shareAppliedDeveloperApproval(s, approvalId, w, share));
}
export async function setAppliedMcpSharing(approvalId: string, share: boolean): Promise<Result<{ statusShared: boolean }>> {
  return runAction((surface, wallets) => shareAppliedMcpApproval(surface, approvalId, wallets, share));
}
export async function appliedMcpApprovalView(approvalId: string): Promise<Result<Awaited<ReturnType<typeof viewAppliedMcpApproval>>>> {
  return runAction((s, w) => viewAppliedMcpApproval(s, approvalId, w));
}
/** The run's status for its owner, read-only (it never loads or resolves a step). */
export async function workflowRunStatusHandoff(approvalId: string): Promise<Result<ClaimedProposal>> {
  return runAction((s, w) => workflowRunStatus(s, approvalId, w));
}
/** The step the owner signs now, once the previous one reconciled (the ordinary single-step proposal the signing surface loads). */
export async function continueWorkflowRunHandoff(approvalId: string): Promise<Result<ClaimedProposal>> {
  return runAction((s, w) => workflowRunContinue(s, approvalId, w));
}
/** The owner chose to confirm each step in their wallet. */
export async function startWorkflowRunHandoff(approvalId: string): Promise<Result<ClaimedProposal>> {
  return runAction((s, w) => workflowRunStart(s, approvalId, w));
}
/** The owner ends the run (nothing in flight) or, for a delegated run, revokes its authorization. */
export async function cancelWorkflowRunHandoff(approvalId: string): Promise<Result<ClaimedProposal>> {
  return runAction((s, w) => workflowRunCancel(s, approvalId, w));
}
/** The owner resumes a halted run whose stopped step submitted nothing. */
export async function resumeWorkflowRunHandoff(approvalId: string, loadStep = true): Promise<Result<ClaimedProposal>> {
  return runAction((s, w) => workflowRunResume(s, approvalId, w, loadStep !== false));
}
/** BUILD-FLOFI-UNIVERSAL-WORKFLOW-002: the owner chose user-funded execution groups for the wallets this browser reported. */
export async function startUserFundedWorkflowRun(approvalId: string, profile: unknown): Promise<Result<ClaimedProposal>> {
  return runAction((s, w) => workflowRunUserFundedStart(s, approvalId, w, profile));
}
/** What the owner's wallet signs for one execution group now (`wallet`: this browser's EVM wallet kind, as `evmWalletKind` reports it). */
export async function prepareUserFundedGroup(approvalId: string, groupIndex: number, handout?: string, wallet?: string | null): Promise<Result<PreparedGroupView>> {
  return runAction((s, w) => workflowRunUserFundedPrepare(s, approvalId, w, groupIndex, handout, wallet ?? undefined));
}
/** BUILD-FLOFI-UFA-006: the owner agreed to what changed since they started the plan (`changes` of the group's preparation). The group is prepared again and compared with it; nothing is signed or sent. */
export async function renewUserFundedGroup(approvalId: string, groupIndex: number, agreed: unknown, handout?: string, wallet?: string | null): Promise<Result<PreparedGroupView>> {
  return runAction((s, w) => workflowRunUserFundedRenew(s, approvalId, w, groupIndex, agreed, handout, wallet ?? undefined));
}
/**
 * ADR-0010: the owner's USDC permit for a group whose network fee Circle fronts and the owner pays in USDC; returns the operation the owner's wallet
 * signs next. Gated exactly as a preparation (the permit authorizes nothing to be sent by itself).
 */
export async function permitUserFundedGroup(approvalId: string, groupIndex: number, permitSignature: string, preparationId: string | null): Promise<Result<PreparedGroupView>> {
  return runAction((s, w) => workflowRunUserFundedPermit(s, approvalId, w, groupIndex, permitSignature, preparationId));
}
/**
 * Owner requirement (FloFi Wallet + Circle): the owner agreed, in FloFi's own Review, to upgrade this FloFi Wallet address to a smart account inside
 * the group's Circle-paid operation. Recorded before FloFi Wallet is asked anything (its signing gate refuses the authorization without it).
 */
export async function consentUserFundedGroupUpgrade(approvalId: string, groupIndex: number, preparationId: string | null): Promise<Result<PreparedGroupView>> {
  return runAction((s, w) => workflowRunUserFundedConsent(s, approvalId, w, groupIndex, preparationId));
}
/**
 * Owner requirement (FloFi Wallet + Circle): the owner answered "Not now" on FloFi's consent card. The group's Circle preparation (nothing of it signed)
 * is withdrawn and its first owner step is loaded into its own flow, which pays its network fee in ETH exactly as before. Nothing is signed or sent.
 */
export async function declineUserFundedGroupCircle(approvalId: string, groupIndex: number, preparationId: string | null): Promise<Result<ClaimedProposal>> {
  return runAction((s, w) => workflowRunUserFundedDecline(s, approvalId, w, groupIndex, preparationId));
}
/** Owner requirement (FloFi Wallet + Circle): the owner's EIP-7702 upgrade authorization; returns the group at its USDC permit stage. */
export async function upgradeUserFundedGroup(approvalId: string, groupIndex: number, signature: string, preparationId: string | null): Promise<Result<PreparedGroupView>> {
  return runAction((s, w) => workflowRunUserFundedUpgrade(s, approvalId, w, groupIndex, signature, preparationId));
}
/** The owner's wallet answer for one prepared group (batch id, user-operation signature or signed Solana transactions). */
export async function authorizeUserFundedGroup(approvalId: string, groupIndex: number, answer: unknown): Promise<Result<ClaimedProposal>> {
  return runAction((s, w) => workflowRunUserFundedAuthorize(s, approvalId, w, groupIndex, answer));
}
/** The transaction hashes of a wallet batch (from `wallet_getCallsStatus`); FloFi re-reads every receipt from the chain. */
export async function reportUserFundedBatch(approvalId: string, groupIndex: number, hashes: string[], notSent = false): Promise<Result<ClaimedProposal>> {
  return runAction((s, w) => workflowRunUserFundedReport(s, approvalId, w, groupIndex, hashes, notSent === true));
}
/**
 * BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001 (History deletion): the owner's wallet rejected this group's batch (EIP-1193 4001). Recorded as a
 * fact only; the server proves it against the chain before an ended attempt may be deleted. Nothing is prepared, signed or sent.
 */
export async function reportUserFundedRejection(approvalId: string, groupIndex: number, requestId: string): Promise<Result<null>> {
  return runAction(async (s, w) => { await workflowRunUserFundedWalletRejected(s, approvalId, w, groupIndex, requestId); return null; });
}
/** Record a wallet refusal without granting any new authorization. */
export async function reportUserFundedRefusal(approvalId: string, groupIndex: number, requestId: string, preparedAt: string, handout: string,
  walletCode: number): Promise<Result<ClaimedProposal>> {
  return runAction((s, w) => workflowRunUserFundedWalletRefused(s, approvalId, w, groupIndex, requestId, preparedAt, handout, walletCode));
}
/** The Universal Workflow Authorization Review of the run: the envelope the owner's passkey signs ONCE (delegated mode). */
export async function reviewWorkflowRunAuthorization(approvalId: string): Promise<Result<WalletWorkflowReviewView>> {
  return runAction((s, w) => workflowRunReview(s, approvalId, w));
}
/** The owner's ONE passkey signature for the whole workflow; the approval link is marked applied with it. */
export async function authorizeWorkflowRunHandoff(secret: string, revision: number, assertion: unknown): Promise<Result<ClaimedProposal>> {
  return runAction((s, w) => workflowRunAuthorize(s, secret, w, revision, assertion));
}
