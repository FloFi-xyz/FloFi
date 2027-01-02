// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD AAVE-V3-EXPANSION-001: completed sequence steps survive a refresh without trusting the browser.
 *
 * The sequence runtime records a completed step (its node, the runtime kind and that runtime's durable run id) when the step's own run is
 * final and reconciled. That pointer is kept in browser storage only as a pointer. After a reload a step counts as completed again only once
 * its runtime's durable server record proves it: the record is final and reconciled, belongs to this workflow and node, and — for a step whose
 * output funds a later step — its delivered amount is recomputed from the record (`deliveredByRecord`), never read from storage. The first
 * step that cannot be proven ends the restored history, so a completed financial action is never offered again and nothing unproven is ever
 * treated as done. Pure apart from the injected reader.
 */
import { evmNativeNetwork } from '@defi-workflow-engine/workflow-contracts';
import { creditAllows, creditedRecord, exactSpend, type DeliveryCredit } from './delivery-credit.ts';
import { boundAmount, deliveredByRecord, fundingAllocations, mayComplete, sameStepNode, SEQUENCE_RUNTIMES, type CompletedStep, type WorkflowSequence } from './workflow-sequence';
import type { Workflow } from './initial-workflow';

/**
 * Runtimes whose durable record can be read back by run id alone (the Swap → Supply composition's runtimes among them). P0 hotfix (execution
 * continuity): the certified Router too, so a reload after Swap → Bridge re-proves the bridge from its reconciled record instead of offering it
 * again (its reader asks each Router network for the run id; a record it cannot read withholds the step, never offers it as new). P0 hotfix
 * (2026-11-13, FIX 2): the universal Router too — a reconciled Swap → universal Bridge reloaded after the bridge settled re-proves the bridge from
 * its own record (verdict, workflow, owner, proven `received`) instead of making it the current step again.
 */
export const RESTORABLE_RUNTIMES: readonly string[] = Object.freeze([...SEQUENCE_RUNTIMES,
  // BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001: a single card the Editor ran as a one-step workflow run (its record is proven server-side for exactly
  // this card: one step, the card's own canonical hash, its state; `editorSingleRunRecord`).
  'workflow-run']);
export const SEQUENCE_RUN_STORAGE_KEY = 'flofi:sequence-run:v1:';
export type StoredCompletion = { readonly nodeId: string; readonly node: string; readonly kind: string; readonly runKey: string; readonly received: string | null };
/** The runs this browser knows as the steps of a workflow. None where storage is refused. */
export function storedRunKeys(workflowId: string): readonly string[] {
  try { return storedCompletions(JSON.parse(localStorage.getItem(SEQUENCE_RUN_STORAGE_KEY + workflowId) ?? 'null'), workflowId).map(({ runKey }) => runKey); } catch { return []; }
}
/** Reads a runtime's durable record by its run id (null when it cannot be read); `sourceChain` is the step's input chain when known. */
export type RecordReader = (kind: string, runKey: string, sourceChain?: string | null,
  /** The step alone, as its runtime received it (a `workflow-run` record is proven against exactly this card). */ card?: Workflow) => Promise<unknown>;

const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
/** What a reader throws for a record that only its own wallet's sign-in opens. */
export const RECORD_NEEDS_SIGN_IN = 'WALLET_SESSION_REQUIRED';
const RUN_KEY = /^[A-Za-z0-9._:-]{8,160}$/;
const sameEcosystem = (a: unknown, b: unknown) => typeof a === 'string' && typeof b === 'string' && a.split(':')[0] === b.split(':')[0];
/** A well-formed pointer is retained for verification against its runtime. */
export function storedCompletions(value: unknown, workflowId: string): readonly StoredCompletion[] {
  if (!isObject(value) || value.workflowId !== workflowId || !Array.isArray(value.completed)) return [];
  const out: StoredCompletion[] = [];
  for (const item of value.completed.slice(0, 64)) {
    if (!isObject(item) || typeof item.nodeId !== 'string' || typeof item.node !== 'string' || typeof item.kind !== 'string' ||
        !RESTORABLE_RUNTIMES.includes(item.kind) ||
        typeof item.runKey !== 'string' || !RUN_KEY.test(item.runKey) || !(item.received === null || typeof item.received === 'string' && /^(0|[1-9][0-9]{0,77})$/.test(item.received))) break;
    out.push({ nodeId: item.nodeId, node: item.node, kind: item.kind, runKey: item.runKey, received: item.received as string | null });
  }
  return out;
}
/**
 * BUILD-FLOFI-EXECUTION-CONTINUITY-FIX-001 (P02): the pointers to keep for a sequence whose step `index` has a run of its own (`run`), or whose completed
 * steps are `completed`. Only completed steps used to be stored, so a bridge still settling when the page was left had no pointer here: when its runtime
 * could not show it again (its wallet's session had ended, its record could not be read, another bridge was opened since) the step was offered as new.
 * A pointer already stored after the completed ones belongs to a run that may exist: it stays until its run ends without completing.
 */
export function keptPointers(stored: readonly StoredCompletion[], completed: readonly StoredCompletion[]): readonly StoredCompletion[] {
  const sameHistory = completed.every((done, index) => stored[index] === undefined || stored[index]!.runKey === done.runKey);
  return sameHistory ? [...completed, ...stored.slice(completed.length)] : completed;
}
/** The pointers once step `index`'s own run is open (it may complete) or ended without completing; null when nothing changes. */
export function followedPointers(stored: readonly StoredCompletion[], completed: readonly StoredCompletion[], run: StoredCompletion, open: boolean): readonly StoredCompletion[] | null {
  const index = completed.length, known = stored[index]?.runKey === run.runKey && stored[index]?.nodeId === run.nodeId;
  if (open) return known || !RESTORABLE_RUNTIMES.includes(run.kind) ? null : [...completed, run];
  return known ? stored.slice(0, index) : null;
}
/** A record that was read and whose run is still open: it ran, whatever a wallet's history says about it. A public swap has no verdict: it is open until its outcome. */
export function openRecord(record: unknown): boolean {
  if (!isObject(record) || !(record.verdict === 'PENDING' || record.verdict === undefined && 'outcome' in record && !record.outcome && !record.divergence)) return false;
  const attempt: unknown = Array.isArray(record.attempts) ? record.attempts.at(-1) : record.attempt;
  if (!isObject(attempt)) return false;
  // An approval alone moved nothing: the step's own request was never made.
  if (attempt.state === 'CONFIRMED' && /^approv/i.test(String(attempt.step ?? ''))) return false;
  // A request that provably never left, or was only being prepared, ran nothing.
  return !['PREPARED', 'RESERVED', 'CANCELLED', 'NOT_SUBMITTED', 'EXPIRED', 'REJECTED', 'REVERTED'].includes(String(attempt.state));
}
/** Whether a step's own run already asked a wallet for anything, or ended: a simulation alone is neither. Such a run is shown as it is, whatever a later step waits for. */
export function requestedRecord(record: unknown): boolean {
  if (!isObject(record)) return false;
  if (record.outcome || record.divergence || record.verdict !== undefined && record.verdict !== 'PENDING') return true;
  return Boolean(record.attempt) || [record.attempts, record.gasless].some(list => Array.isArray(list) && list.length > 0);
}
/**
 * States of a request that never reached a chain, or was undone by it whole. A prepared one is not here: its answer may have been lost. Nor is one the wallet said
 * it refused (`REJECTED`, or a bridge's `CANCELLED` with the note of `refusalNote`): that is the page's word, and a wallet can relay a transaction it reported as refused.
 * Nor a relayed one that reverted: what its owner signed can be sent again. A Solana wallet only signs, so without its bytes there is nothing to send.
 */
const NEVER_RAN: readonly string[] = ['CANCELLED', 'NOT_SUBMITTED', 'EXPIRED', 'REVERTED'];
const REFUSED = /_(?:REJECTED|WALLET_UNAUTHORIZED|WALLET_METHOD_UNSUPPORTED)$/;
/** Notes of a request its service proved, on chain, that can never land any more. */
const PROVEN_EXPIRED: readonly unknown[] = ['UNIVERSAL_TRANSACTION_EXPIRED_NOT_EXECUTED', 'ROUTER_SUBMISSION_EXPIRED_NOT_EXECUTED'];
const endedUnrun = (attempt: Record<string, unknown>) => attempt.state === 'NOT_FOUND' ? PROVEN_EXPIRED.includes(attempt.note)
  : NEVER_RAN.includes(String(attempt.state)) && !(attempt.state === 'CANCELLED' && attempt.ecosystem !== 'SOLANA' && REFUSED.test(String(attempt.note ?? '')))
    && !(attempt.state === 'REVERTED' && isObject(attempt.receipt) && attempt.receipt.submissionKind === 'DELEGATED_SINGLE');
export type RefundState = 'FULL' | 'PARTIAL' | 'UNKNOWN' | 'PENDING';
export const REFUND_NOTICE = {
  FULL: 'The full input was returned. Check your current balance and review the bridge again before signing.',
  PARTIAL: 'Only part of the payment was refunded. Check the receipt and current balance before making another plan.',
  UNKNOWN: 'The full refund in the original asset is unverified. Check the receipt and your balance before trying again.',
  PENDING: 'Refund verification is pending. Check the status before trying again.',
} as const;
const positiveUnits = (value: unknown): value is string => typeof value === 'string' && /^[1-9][0-9]{0,77}$/.test(value);
/** Compare atomic units of the actual debit and verified credit. Network fees stay in the receipt.
 * A wrapped input returned as native, or a destination refund, cannot fund the same step. */
export function bridgeRefundState(kind: string, record: unknown): RefundState | null {
  if ((kind !== 'router' && kind !== 'universal') || !isObject(record)) return null;
  if (record.verdict !== 'REFUNDED') {
    if (record.verdict === 'PENDING' && (isObject(record.lastHint) && (record.lastHint.status === 'REFUNDED' || record.lastHint.refundTxHash)
      || record.error === 'UNIVERSAL_REFUND_NOT_OBSERVED' || record.error === 'ROUTER_REFUND_NOT_OBSERVED' || record.error === 'ROUTER_FILL_DEADLINE_PASSED_REFUND_EXPECTED'
      || record.error === 'UNIVERSAL_PROVIDER_REPORTED_FAILURE_REFUND_EXPECTED')) return 'PENDING';
    return record.refund || record.phase === 'REFUNDED' ? 'UNKNOWN' : null;
  }
  const { source, refund, review, owner } = record;
  if (record.phase !== 'REFUNDED' || record.destination !== null || !isObject(source) || !isObject(refund) ||
      !isObject(review) || !isObject(review.route) || typeof owner !== 'string' || !owner || refund.recipient !== owner ||
      typeof refund.transactionHash !== 'string' || !refund.transactionHash || typeof source.transactionHash !== 'string' || !source.transactionHash ||
      source.transactionHash === refund.transactionHash || !positiveUnits(source.ownerDebit) || !positiveUnits(refund.amount)) return 'UNKNOWN';
  const route = review.route, token = route.inputToken;
  if (route.depositor !== owner || route.refundAddress !== owner || typeof route.sourceChain !== 'string' || !route.sourceChain ||
      !isObject(token) || token.chainId !== route.sourceChain || route.inputAmount !== source.ownerDebit) return 'UNKNOWN';
  if (kind === 'router') {
    // The certified adapter verifies only the source token, on its own network.
    if (source.safe !== true || source.depositor !== owner || source.inputAmount !== source.ownerDebit ||
        typeof token.address !== 'string' || !token.address || refund.chainId !== undefined && refund.chainId !== route.sourceChain ||
        refund.token !== undefined && refund.token !== token.address) return 'UNKNOWN';
  } else {
    const asset = token.kind === 'NATIVE' && token.address === null ? 'native' : token.kind === 'TOKEN' && typeof token.address === 'string' ? token.address : null;
    if (source.final !== true || source.chainId !== route.sourceChain || refund.chainId !== route.sourceChain || !asset || refund.token !== asset) return 'UNKNOWN';
  }
  if (refund.amount !== source.ownerDebit) return BigInt(refund.amount) < BigInt(source.ownerDebit) ? 'PARTIAL' : 'UNKNOWN';
  // Router proves inclusion of the refund, but its safe flag covers only the earlier deposit.
  return kind === 'router' ? 'UNKNOWN' : 'FULL';
}
/** A bridge's record that will not end by itself: no transaction of it is known to be on its way. Its own wallet may hold what is missing (a hash this browser never reported). */
function stalledBridge(kind: string, record: unknown): boolean {
  if (kind !== 'router' && kind !== 'universal' || !isObject(record)) return false;
  const last: unknown = Array.isArray(record.attempts) ? record.attempts.at(-1) : null;
  return record.verdict !== 'PENDING' || !isObject(last) || !['PENDING', 'CONFIRMED'].includes(String(last.state));
}
/** Runtimes of one Solana transaction. Theirs says `NOT_EXECUTED` once the chain proved that it expired, or its relay that it was refused, and `DIVERGENT` for one that failed whole. */
const SOLANA_ONE: readonly string[] = ['solana-swap', 'solana-transfer'];
const recordWorkflow = (record: Record<string, unknown>) => isObject(record.workflow) ? record.workflow : isObject(record.review) && isObject(record.review.workflow) ? record.review.workflow : null;
/**
 * KAN-126: whether the durable record of this very step proves that its run is eligible for a new simulation: every request it holds ended without running (a confirmed
 * approval moves nothing), it holds none, or its bridge is over and proven refunded in full where it was spent. Only this releases a step whose run was remembered, for its own new simulation,
 * Review and signature. A record that was not read, one of another workflow, a divergence and a request that was only prepared prove nothing.
 */
export function releasedByRecord(kind: string, record: unknown, workflowId: string, nodeId: string): boolean {
  // A grouped run and a pool have no request list of this form: their own runtime says how they ended.
  if (!['public', 'router', 'universal', 'supply', 'solana-swap', 'solana-transfer'].includes(kind) || !isObject(record) || record.divergence || record.outcome) return false;
  const refund = bridgeRefundState(kind, record);
  if (refund && refund !== 'FULL' || !refund && (kind === 'router' || kind === 'universal') && record.source) return false;
  const refunded = refund === 'FULL', solana = SOLANA_ONE.includes(kind) && (record.verdict === 'NOT_EXECUTED' || record.verdict === 'DIVERGENT');
  if (refunded || solana) { /* Read below: it must still be this step's record. */ }
  else if (kind === 'public' ? !('outcome' in record) || Array.isArray(record.gasless) && record.gasless.length > 0 : record.verdict !== 'PENDING' && record.verdict !== 'FAILED') return false;
  const workflow = recordWorkflow(record);
  if (!workflow || workflow.workflowId !== workflowId || !Array.isArray(workflow.nodes) || !workflow.nodes.some(node => isObject(node) && node.nodeId === nodeId)) return false;
  const attempts: unknown = Array.isArray(record.attempts) ? record.attempts : 'attempt' in record ? record.attempt ? [record.attempt] : [] : null;
  if (refunded) return true;
  const last: unknown = Array.isArray(attempts) ? attempts.at(-1) : null;
  if (solana) return isObject(last) && (record.verdict === 'DIVERGENT' ? last.state === 'REVERTED' : last.state === 'EXPIRED' || last.state === 'NOT_FOUND');
  return Array.isArray(attempts) && attempts.every(attempt => isObject(attempt) && (endedUnrun(attempt) || attempt.state === 'CONFIRMED' && /^approv/i.test(String(attempt.step ?? ''))));
}
/** A runtime's durable record is final, reconciled and is the run of this workflow's node. */
const sequenceRecordFormat: Readonly<Record<string, string | readonly string[]>> = {
  transfer: 'gryloo.native-transfer-run.v1',
  'solana-transfer': 'gryloo.solana-transfer-run.v1',
  // KAN-158: a position that was opened, or one whose fees were collected, that was reduced or that was closed. The second was refused here, so a collection that landed was "not confirmed" after a reload.
  'uniswap-pool': ['flofi.uniswap-liquidity-run.v1', 'flofi.uniswap-position-run.v1'],
  'solana-pool': 'gryloo.orca-liquidity-run.v1',
  // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a Kamino Lend / Jupiter Lend run.
  'solana-lending': 'gryloo.solana-lending-run.v1',
};
export function completedByRecord(kind: string, record: unknown, workflowId: string, nodeId: string): boolean {
  if (!isObject(record)) return false;
  const format = sequenceRecordFormat[kind];
  if (format && ![format].flat().includes(String(record.format))) return false;
  const final = kind === 'public' ? isObject(record.outcome) && !record.divergence : RESTORABLE_RUNTIMES.includes(kind) && record.verdict === 'RECONCILED';
  const workflow = recordWorkflow(record);
  return final && Boolean(workflow) && workflow!.workflowId === workflowId && Array.isArray(workflow!.nodes) &&
    workflow!.nodes.some(node => isObject(node) && node.nodeId === nodeId);
}
/** No credit is too old at this time. */
const ANY_AGE = new Date(0);
/**
 * BUILD-FLOFI-WORKFLOW-FAST-CONTINUATION-001: whether bridge step `index` hands over to the next one before it reconciles: its own record holds a verified delivery that is enough for exactly what
 * the next step takes (`delivery-credit.ts`), read lately enough at `now`. One bridge at a time, never the last step, and never to another bridge, whose runtime still shows this one.
 */
export function settlingHandover(kind: string, record: unknown, sequence: Pick<WorkflowSequence, 'steps'>, index: number, completed: readonly CompletedStep[], now = new Date()): { readonly received: string; readonly settling: DeliveryCredit } | null {
  const step = sequence.steps[index], next = sequence.steps[index + 1], node = next?.projection.nodes[0], credited = kind === 'universal' || kind === 'router' ? creditedRecord(record) : null;
  if (!step || !next || !node || !credited || node.actionType === 'asset.bridge' || completed.slice(0, index).some(done => done.settling)) return null;
  const received = deliveredByRecord(kind, credited.record, step.output);
  if (!received || received === '0') return null;
  const takes = next.funding.length === 1 && next.fundedBy === index ? boundAmount(next, [...completed.slice(0, index), { nodeId: step.nodeId, node: '', received, runKey: null }]) : null;
  const exact = takes && next.input ? exactSpend({ action: node.actionType, chain: next.chainId, address: next.input.address, amount: takes }, evmNativeNetwork(next.chainId)?.wrapped ?? null) : null;
  return creditAllows(credited.credit, exact, now) ? { received, settling: credited.credit } : null;
}
/** The wallet that executed a step, from the runtime's own durable record (lower-case EVM address or Solana key); null when not recorded. */
export function ownerByRecord(kind: string, record: unknown): string | null {
  if (!isObject(record)) return null;
  const gasless = kind === 'public' && isObject(record.quote) && isObject(record.quote.gas) && record.quote.gas.mechanism === 'ZEROX_GASLESS_SWAP'
    && Array.isArray(record.gasless) ? record.gasless.findLast(attempt => isObject(attempt) && attempt.state === 'CONFIRMED' && attempt.final === true) : null;
  const value = isObject(gasless) ? gasless.account
    : kind === 'public' && Array.isArray(record.attempts) && isObject(record.attempts.at(-1)) ? (record.attempts.at(-1) as Record<string, unknown>).account
    : (kind === 'supply' || kind === 'transfer') && isObject(record.review) ? record.review.account
    : ['solana-swap', 'solana-pool', 'solana-transfer', 'solana-lending'].includes(kind) && isObject(record.review) ? record.review.owner
    : kind === 'router' || kind === 'workflow-run' || kind === 'uniswap-pool' ? record.owner
    // A universal route's owner deposited on the source chain. Review (round 2): across ecosystems the funds land with the wallet the Review bound
    // as recipient (the owner's wallet of the other ecosystem, possibly resolved from the account or Credentials): a later step that spends that
    // delivery continues only with that wallet (never "nobody", which skipped the wallet-continuity check).
    : kind === 'universal' && isObject(record.review) && isObject(record.review.route)
      ? sameEcosystem(record.review.route.sourceChain, record.review.route.destinationChain) ? record.owner : record.review.recipient : null;
  return typeof value === 'string' && value ? /^0x[0-9a-fA-F]{40}$/.test(value) ? value.toLowerCase() : value : null;
}
/** The wallet an order was prepared for: the one that signs and pays it. Not `ownerByRecord`, which names who holds a cross-chain delivery. */
export function payerByRecord(kind: string, record: unknown): string | null {
  return kind === 'universal' ? isObject(record) && typeof record.owner === 'string' ? record.owner : null : ownerByRecord(kind, record);
}
type ReceiptOf = (kind: string, record: unknown, step: { readonly nodeId: string; readonly runKey: string; readonly owner: string | null }, card: Workflow) => unknown;
/**
 * The longest prefix of `stored` that the runtimes' durable records prove for this exact workflow and sequence. Allocations, owners and delivered
 * amounts are recomputed; a delivered amount that differs from the pointer's, or that a later step needs but the record does not prove, stops
 * the restoration there. `unreadable` is true when it stopped because a record could not be read (retry; never treat the step as new).
 */
export async function proveCompletions(stored: readonly StoredCompletion[], workflow: Workflow, sequence: WorkflowSequence | null,
  read: RecordReader, /** The step after them has a run of its own: a credit that only grew old still stands. */ goneOn = false,
  /** KAN-163: what the page shows of a proven step's record (`step-receipt.ts`). Given by the page alone: this module is read by the channels and the agent too, which show none. */ receiptOf: ReceiptOf | null = null): Promise<{ readonly proven: CompletedStep[]; readonly unreadable: boolean;
  /** Whether the run of the record it stopped at is still open; absent when that record could not be read, which says nothing about it. */ readonly open?: boolean;
  /** KAN-126: the record permits fresh simulation after non-execution or a proven full refund. */ readonly released?: true; readonly refund?: RefundState;
  /** The record it stopped at opens only with its own wallet's sign-in, or will not end by itself without it; absent when the read itself failed. */ readonly signIn?: true }> {
  const proven: CompletedStep[] = [];
  if (!sequence) return { proven, unreadable: false };
  for (const [index, item] of stored.entries()) {
    const step = sequence.steps[index], node = step && workflow.nodes.find(candidate => candidate.nodeId === step.nodeId);
    if (!step || !node || step.nodeId !== item.nodeId || !sameStepNode(item.node, node)) break;
    if (!RESTORABLE_RUNTIMES.includes(item.kind)) return { proven, unreadable: true };
    let record: unknown;
    try { record = await read(item.kind, item.runKey, step.chainId, step.projection); }
    catch (cause) { return { proven, unreadable: true, ...cause instanceof Error && cause.message === RECORD_NEEDS_SIGN_IN ? { signIn: true as const } : {} }; }
    if (record === null || record === undefined) return { proven, unreadable: true };
    // BUILD-FLOFI-WORKFLOW-FAST-CONTINUATION-001: a bridge that delivered and still settles is where it was before the page was left: the next step goes on.
    const original = isObject(record) ? recordWorkflow(record) : null, early = original?.workflowId === workflow.workflowId && Array.isArray(original.nodes) && original.nodes.some(n => isObject(n) && n.nodeId === item.nodeId)
      ? settlingHandover(item.kind, record, sequence, index, proven, goneOn ? ANY_AGE : undefined) : null;
    if (early) {
      const owner = ownerByRecord(item.kind, record);
      proven.push({ nodeId: item.nodeId, node: item.node, ...early, runKey: item.runKey, kind: item.kind, ...owner ? { owner } : {}, allocations: fundingAllocations(step, proven) });
      continue;
    }
    if (!completedByRecord(item.kind, record, workflow.workflowId, item.nodeId)) {
      const refund = bridgeRefundState(item.kind, record);
      if (refund) {
        const original = isObject(record) && recordWorkflow(record);
        if (!original || original.workflowId !== workflow.workflowId || !Array.isArray(original.nodes) ||
            !original.nodes.some(n => isObject(n) && n.nodeId === item.nodeId) || !isObject(record) || record.id !== item.runKey ||
            !isObject(record.review) || record.review.nodeId !== item.nodeId) return { proven, unreadable: true };
      }
      const released = releasedByRecord(item.kind, record, workflow.workflowId, item.nodeId);
      return { proven, unreadable: true, open: openRecord(record), ...refund ? { refund } : {},
        ...released ? { released: true as const } : stalledBridge(item.kind, record) ? { signIn: true as const } : {} };
    }
    // It ran and is done; it counts as the workflow's progress once the bridge before it does.
    if (!mayComplete(proven, sequence.steps[index + 1])) return { proven, unreadable: true, open: true };
    const received = deliveredByRecord(item.kind, record, step.output), owner = ownerByRecord(item.kind, record);
    const funds = sequence.steps.some(later => later.funding.some(funding => funding.fundedBy === index));
    const mismatch = item.received !== null && received !== item.received;
    if (mismatch || (funds && received === null)) {
      // BUILD-FLOFI-MAINNET-BRIDGE-RECONCILIATION-003: a universal bridge its own record proves completed has executed, even when the delivered
      // amount is not independently proven (an ERC-20 delivery without RELAY_EVM_TOKEN_V1 — including a pointer an earlier client stored with
      // an amount it no longer proves). It is restored as completed with no provable amount, so the dependent step shows DELIVERY_NOT_PROVEN
      // and the bridge is never offered again. Only two proven amounts that disagree stay unverified (retry; never a new step).
      if (item.kind === 'universal' && mismatch && received !== null) return { proven, unreadable: true };
      if (item.kind !== 'universal') return { proven, unreadable: true };
    }
    const receipt = receiptOf?.(item.kind, record, { nodeId: item.nodeId, runKey: item.runKey, owner: payerByRecord(item.kind, record) }, step.projection);
    proven.push({ ...receipt ? { receipt } : {}, nodeId: item.nodeId, node: item.node, received, runKey: item.runKey, kind: item.kind, ...owner ? { owner } : {}, allocations: fundingAllocations(step, proven) });
  }
  return { proven, unreadable: false };
}
