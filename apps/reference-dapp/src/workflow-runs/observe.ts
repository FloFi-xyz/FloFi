// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-CHAT-E2E-001: what an owner-signed step's own flow runs say about it, read server-side AS the step's wallet through the deployment's
 * runtime (the same reads `sharedRuns` makes for a single proposal). A step's runs are the runs of its flow, of its wallet, created after the
 * owner loaded the step, whose reviewed workflow hashes EXACTLY to the step's resolved hash. Only the flow's reconciled evidence can make a
 * step RECONCILED; a read-model flag never does. The verdict:
 *
 *   RECONCILED            a run reconciled (its evidence outcome is RECONCILED and the run has no error or pending observation)
 *   UNCERTAIN             a run submitted something whose outcome is not known yet (the flow keeps observing; nothing is retried here)
 *   FAILED                a run's submission reconciled as a failure, or a pinned Router attempt definitively ended before sending
 *   OPEN                  nothing submitted yet (no run, a run before signature, or runs that failed before any submission — the owner
 *                         may try again in the same signing surface, which is the flow's own behaviour)
 *
 * Several reconciled runs can match the same wallet and workflow hash. The runner considers them oldest first and atomically claims one
 * execution for this step. An execution already claimed by another step cannot supply this step's output.
 */
import { BITCOIN_MAINNET } from '@defi-workflow-engine/workflow-contracts';
import type { FlowName } from '../../backend/flows.ts';
import type { Workflow } from '../domain/initial-workflow';
import { semanticWorkflowHash } from '../engine/strategy-engine';
import type { McpRuntime as EngineRuntime } from '../mcp/runtime.ts';
import { isApprovalAttempt, refusedByWallet } from './external-step.ts';
import type { OwnerStepOutcome, StepOutcome } from './pg-store.ts';
import { amountsFromOwnerRecord, creditedAmounts } from './received-amounts.ts';
import { STEP_DELIVERED, type StepCredit } from '../domain/delivery-credit.ts';

export type StepVerdict = { readonly verdict: 'RECONCILED'; readonly outcomes: readonly OwnerStepOutcome[] }
  | { readonly verdict: 'UNCERTAIN'; readonly outcome: OwnerStepOutcome; readonly code: string }
  | { readonly verdict: 'FAILED'; readonly outcome: OwnerStepOutcome; readonly code: string }
  | { readonly verdict: 'OPEN'; readonly lastError: string | null; readonly runs: number; /** Wallet requests of those runs that could still send something. Absent: not counted. */ readonly asked?: number; /** Those of `asked` that pay: a token approval alone moves nothing. */ readonly payments?: number;
      /** BUILD-FLOFI-EXECUTION-RECONCILIATION-002: more candidate runs existed than were read (MAX_CANDIDATES): `runs: 0` then proves nothing. */
      readonly truncated?: boolean }
  | { readonly verdict: 'UNAVAILABLE'; readonly code: string };

type Attempt = { readonly transactionHash?: unknown; readonly state?: unknown };
const MAX_CANDIDATES = 16;
const CODE = /^[A-Z][A-Z0-9_]{2,80}$/;
const ROUTER_UNSENT = new Set(['ROUTER_REJECTED', 'ROUTER_WALLET_UNAUTHORIZED', 'ROUTER_WALLET_METHOD_UNSUPPORTED', 'ROUTER_WALLET_NOT_SUBMITTED']);
const completionStatus = (status: string) => status === 'RECONCILED' || status === 'COMPLETED';
const object = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
/** The workflow a flow record reviewed, wherever the flow keeps it (review, workflow, or the first of several reviews). */
function reviewedWorkflows(record: unknown): unknown[] {
  const r = record && typeof record === 'object' ? record as { review?: { workflow?: unknown }; workflow?: unknown; reviews?: { workflow?: unknown }[] } : {};
  return [r.review?.workflow, r.workflow, Array.isArray(r.reviews) ? r.reviews[0]?.workflow : undefined].filter(w => w && typeof w === 'object');
}
const hashes = (attempts: readonly unknown[]) => attempts.map(a => (a as Attempt).transactionHash).filter((h): h is string => typeof h === 'string' && h.length > 0);
type Transaction = StepOutcome['transactions'][number];

/** The Router's durable state distinguishes proved non-submission from an unanswered wallet request. */
function refusedRouterCode(record: unknown): string | null {
  const run = object(record);
  if (run?.format !== 'flofi.router-run.v1' || run.verdict !== 'PENDING' || run.phase !== 'PREPARED' || run.authorization !== null
    || run.source !== null || run.destination !== null || run.refund !== null || run.evidence !== null
    || !Array.isArray(run.attempts) || run.attempts.length === 0) return null;
  for (const raw of run.attempts) {
    const attempt = object(raw);
    if (attempt?.state !== 'CANCELLED' || (attempt.step !== 'APPROVAL' && attempt.step !== 'DEPOSIT') || attempt.reconciled !== false
      || attempt.transactionHash !== null || attempt.replacementHash !== null || attempt.conflictingTransactionHash != null || attempt.receipt !== null
      || typeof attempt.note !== 'string' || !ROUTER_UNSENT.has(attempt.note)) return null;
  }
  const latest = object(run.attempts.at(-1))?.note;
  return typeof latest === 'string' && latest === run.error ? latest : null;
}

/** A terminal bridge's verified delivery or refund is a separate transaction, often on a different chain from its wallet attempts. */
function bridgeSettlement(flow: FlowName, value: unknown, sourceChain: string): Transaction | null {
  const universal = flow === 'crosschain-universal';
  if (!universal && flow !== 'crosschain-router' && !flow.startsWith('crosschain-router-')) return null;
  const record = object(value);
  const refunded = record?.verdict === 'REFUNDED';
  if (!refunded && record?.verdict !== 'RECONCILED') return null;
  const settlement = object(refunded ? record?.refund : record?.destination);
  if (!settlement || !refunded && (universal ? settlement.final !== true : settlement.safe !== true)) return null;
  // A universal refund counts only once the source deposit is final (the server verifies the refund itself on the source or destination chain).
  if (refunded && universal && object(record?.source)?.final !== true) return null;
  const chain = universal ? settlement.chainId : refunded ? sourceChain : object(object(record?.review)?.intent)?.destinationChain;
  const hash = settlement.transactionHash;
  if (typeof chain !== 'string' || typeof hash !== 'string') return null;
  if (/^eip155:[1-9][0-9]*$/.test(chain) && /^0x[0-9a-f]{64}$/.test(hash)
      || /^solana:[1-9A-HJ-NP-Za-km-z]+$/.test(chain) && /^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(hash)
      // BTC-NATIVE-001: a final Bitcoin Mainnet delivery (64-hex txid, no prefix) is the run's public delivery fact too.
      || universal && chain === BITCOIN_MAINNET && /^[0-9a-f]{64}$/.test(hash)) return { chain, hash };
  return null;
}

/** The states of a wallet request that sent nothing and never can. */
const UNSENT_ATTEMPT: ReadonlySet<string> = new Set(['CANCELLED', 'REJECTED', 'EXPIRED']);
/** Observes one owner-signed step. `chain` is the step's CAIP-2 chain (for the public transaction facts). */
export async function observeOwnerStep(runtime: EngineRuntime, input: { readonly flow: string; readonly wallet: string; readonly workflowHash: string;
  readonly claimedAt: Date; readonly chain: string; readonly now: Date; readonly pinnedExecutionId?: string;
  /**
   * BUILD-FLOFI-AUTOMATION-COMPLETE-001: every request of this step, and everything FloFi sends for it, passes one gate that lets one run through at a time (`external-step.ts`). A prompt that is only open
   * then binds the step to nothing: the owner who closes it can ask again. And what was prepared and never let through can no longer be sent.
   */
  readonly gated?: boolean;
  /** BUILD-FLOFI-UNIVERSAL-WORKFLOW-002: the run's own wallets by namespace — a bridge delivery to any other recipient funds no later step. */
  readonly ownerWallets?: Readonly<Partial<Record<'eip155' | 'solana', string>>> }): Promise<StepVerdict> {
  if (!runtime.runs || !runtime.record) return { verdict: 'UNAVAILABLE', code: 'WORKFLOW_RUN_OBSERVATION_UNAVAILABLE' };
  const flow = input.flow as FlowName, since = input.claimedAt.getTime() - 1_000;
  let candidates: readonly { runId: string }[], truncated = false;
  if (input.pinnedExecutionId) candidates = [{ runId: input.pinnedExecutionId }];
  else {
    const listed = await runtime.runs(flow, input.wallet);
    if (!listed.ok) return { verdict: 'UNAVAILABLE', code: listed.code };
    const recent = listed.value.filter(r => r.flow === flow && Date.parse(r.updatedAt) >= since);
    // Both owner run listings (embedded and remote) return the 25 most recent runs, more than MAX_CANDIDATES, so a cut is always detectable here.
    truncated = recent.length > MAX_CANDIDATES;
    candidates = recent.slice(0, MAX_CANDIDATES);
  }
  type Seen = { /** Requests a wallet may still answer: neither cancelled, refused nor expired. */ asked: number; payments: number; /** Whether a payment of it left: only an approval, or a prompt without an answer, is none. */ left: boolean; refunded: boolean; runId: string; createdAt: number; status: string; provenance: string; errorCode: string | null; needsObservation: boolean; submitted: readonly string[];
    refusedBeforeSend: string | null;
    evidence: { environment: string; outcome: string; bundleHash: string } | null; settlement: Transaction | null; spent: StepOutcome['spent']; received: StepOutcome['received'];
    /** What a bridge that is not reconciled yet delivered to the run's own wallet. */ credit: StepCredit | null };
  const seen: Seen[] = [];
  for (const candidate of candidates) {
    const run = await runtime.run(candidate.runId, input.wallet);
    if (!run.ok) return { verdict: 'UNAVAILABLE', code: run.code };
    if (!run.value || run.value.runId !== candidate.runId || run.value.flow !== flow || Date.parse(run.value.createdAt) < since) continue;
    const record = await runtime.record(flow, candidate.runId, input.wallet);
    if (!record.ok) return { verdict: 'UNAVAILABLE', code: record.code };
    if (!reviewedWorkflows(record.value).some(w => { try { return semanticWorkflowHash(w as Workflow) === input.workflowHash; } catch { return false; } })) continue;
    let evidence: Seen['evidence'] = null;
    if (run.value.hasEvidence) {
      const e = await runtime.evidence(flow, candidate.runId, input.wallet);
      if (!e.ok && !completionStatus(run.value.status)) return { verdict: 'UNAVAILABLE', code: e.code };
      if (e.ok && e.value) evidence = { environment: e.value.environment, outcome: e.value.outcome, bundleHash: e.value.bundleHash };
    }
    const amounts = amountsFromOwnerRecord(record.value);
    const verdict = object(record.value)?.verdict;
    // A delivery to someone other than the run's own wallet on that network is not the owner's to spend in a later step.
    const isForeign = ({ recipient, recipientChain }: Pick<typeof amounts, 'recipient' | 'recipientChain'>) => {
      const owner = recipientChain && input.ownerWallets ? input.ownerWallets[recipientChain.startsWith('solana:') ? 'solana' : 'eip155'] : undefined;
      return recipient !== undefined && owner !== undefined && (recipientChain?.startsWith('solana:') ? recipient !== owner : recipient.toLowerCase() !== owner.toLowerCase());
    };
    const foreign = isForeign(amounts), credited = creditedAmounts(record.value);
    const attempts = (Array.isArray(run.value.attempts) ? run.value.attempts : []).map(attempt => object(attempt) ?? {}), payments = attempts.filter(attempt => !isApprovalAttempt(attempt.step)), refusal = refusedByWallet(record.value);
    const outstanding = (requests: typeof attempts) => requests.filter(({ state }) => !UNSENT_ATTEMPT.has(String(state)) && !(state === 'NOT_FOUND' && refusal) && !(input.gated && state === 'PREPARED')).length;
    seen.push({ left: hashes(payments).length > 0,
      asked: outstanding(input.gated ? payments : attempts), payments: outstanding(payments), refunded: verdict === 'REFUNDED' || run.value.status === 'REFUNDED', runId: run.value.runId, createdAt: Date.parse(run.value.createdAt),
      status: run.value.status, provenance: run.value.provenance, errorCode: run.value.errorCode,
      needsObservation: run.value.needsObservation, submitted: hashes(Array.isArray(run.value.attempts) ? run.value.attempts : []), evidence,
      refusedBeforeSend: input.pinnedExecutionId && (flow === 'crosschain-router' || flow.startsWith('crosschain-router-')) ? refusedRouterCode(record.value) : null,
      settlement: bridgeSettlement(flow, record.value, input.chain),
      spent: amounts.spent, received: foreign ? [] : amounts.received, credit: credited && !isForeign(credited) ? credited.credit : null });
  }
  if (input.pinnedExecutionId && !seen.length) return { verdict: 'UNAVAILABLE', code: 'WORKFLOW_RUN_OBSERVATION_UNAVAILABLE' };
  seen.sort((a, b) => a.createdAt - b.createdAt || (a.runId < b.runId ? -1 : 1));
  const outcomeOf = (s: Seen, settlement: Transaction | null = null): OwnerStepOutcome => {
    const transactions = [...new Set(s.submitted)].map(hash => ({ chain: input.chain, hash }));
    if (settlement && !transactions.some(tx => tx.chain === settlement.chain && tx.hash === settlement.hash)) transactions.push(settlement);
    return { kind: 'OWNER_RUN', executionId: s.runId, flow: input.flow, status: s.status, provenance: s.provenance, transactions, evidence: s.evidence,
      spent: s.spent, received: s.received, observedAt: input.now.toISOString() };
  };
  const pendingOutcome = (s: Seen): OwnerStepOutcome => ({ kind: 'OWNER_RUN', executionId: s.runId, flow: input.flow,
    status: s.status, transactions: [], evidence: null, spent: [], received: [], observedAt: input.now.toISOString(), ...s.credit ? { credit: s.credit } : {} });
  // The same rule as `sharedRuns`: only reconciled evidence of an error-free, fully observed run is a reconciled step.
  const reconciled = seen.filter(s => !s.refunded && !s.needsObservation && s.errorCode === null && s.evidence?.outcome === 'RECONCILED' && Boolean(s.evidence.bundleHash && s.evidence.environment)
    && completionStatus(s.status));
  if (reconciled.length) return { verdict: 'RECONCILED', outcomes: reconciled.map(s => outcomeOf(s, s.settlement)) };
  const pending = seen.find(s => s.needsObservation && (!input.gated || s.left));
  // A delivery already verified on its network says so, whatever its reconciliation still waits for.
  if (pending?.credit) return { verdict: 'UNCERTAIN', outcome: pendingOutcome(pending), code: STEP_DELIVERED };
  if (pending) return { verdict: 'UNCERTAIN', outcome: pendingOutcome(pending), code: pending.errorCode && CODE.test(pending.errorCode) ? pending.errorCode : 'STEP_OUTCOME_PENDING' };
  // A reported completion without readable evidence still represents a potentially executed action. Never reopen its signing proposal.
  const unproven = seen.find(s => completionStatus(s.status));
  if (unproven) return { verdict: 'UNCERTAIN', outcome: pendingOutcome(unproven), code: 'STEP_RECONCILIATION_EVIDENCE_UNAVAILABLE' };
  // A pinned refusal ends this proposal without reopening a step or discarding a prior financial attempt.
  const refused = seen.find(s => s.refusedBeforeSend && s.refusedBeforeSend === s.errorCode && !s.evidence && s.submitted.length === 0);
  if (refused?.refusedBeforeSend) return { verdict: 'FAILED', outcome: pendingOutcome(refused), code: refused.refusedBeforeSend };
  // BUILD-FLOFI-UNIVERSAL-WORKFLOW-002: a bridge whose provider refunded the deposit delivered nothing: the step failed (it is never left open).
  const refunded = seen.find(s => s.refunded && s.status === 'REFUNDED' && !s.needsObservation && s.settlement !== null && s.submitted.length > 0);
  if (refunded) return { verdict: 'FAILED', outcome: outcomeOf(refunded, refunded.settlement), code: 'BRIDGE_REFUNDED' };
  const unverifiedRefund = seen.find(s => s.refunded);
  if (unverifiedRefund) return { verdict: 'UNCERTAIN', outcome: pendingOutcome(unverifiedRefund), code: 'STEP_RECONCILIATION_EVIDENCE_UNAVAILABLE' };
  // A run that failed AFTER submitting something reconciled as a failure: irreversible (fees were paid), never retried by the run.
  const failed = seen.find(s => s.errorCode !== null && s.submitted.length > 0);
  if (failed) return { verdict: 'FAILED', outcome: outcomeOf(failed), code: failed.errorCode! };
  const last = seen.at(-1);
  return { verdict: 'OPEN', lastError: last?.errorCode ?? null, runs: seen.length, asked: seen.reduce((sum, s) => sum + s.asked, 0), payments: seen.reduce((sum, s) => sum + s.payments, 0), ...truncated ? { truncated } : {} };
}
